import React, { useRef, useState } from 'react';

const template = [
  'O|Example Organization',
  'D|Example Organization|Jane|Driver|jane@example.com|100|Safe driving|ChangeMe123',
  'S|Example Organization|Sam|Sponsor|sam@example.com|||ChangeMe123',
].join('\n');

const readChunk = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('Unable to read the file.'));
  reader.readAsArrayBuffer(blob);
});

export default function AdminBulkUpload({ onComplete }) {
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);

  const upload = async (event) => {
    event.preventDefault();
    if (!file || uploading) return;
    setUploading(true);
    setResult(null);
    const errors = [];
    let processed = 0;
    let lineNumber = 0;
    let remaining = '';
    let interrupted = '';
    const decoder = new TextDecoder();

    const processLine = async (line) => {
      lineNumber += 1;
      const record = line.replace(/\r$/, '');
      if (!record.trim()) return;
      let response;
      try {
        response = await fetch('/api/admin/bulk-import/record', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ record }),
        });
      } catch {
        throw new Error(`Connection lost on line ${lineNumber}. Check the results before retrying; this line may have been processed.`);
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`Upload stopped on line ${lineNumber}: ${data.message || 'The server could not process the record.'}`);
        }
        errors.push({ line: lineNumber, message: data.message || 'Unable to process this record.' });
        return;
      }
      processed += 1;
      if (data.warning) errors.push({ line: lineNumber, message: data.warning });
    };

    try {
      for (let offset = 0; offset < file.size; offset += 65536) {
        const bytes = await readChunk(file.slice(offset, offset + 65536));
        remaining += decoder.decode(bytes, { stream: true });
        let newline = remaining.indexOf('\n');
        while (newline !== -1) {
          await processLine(remaining.slice(0, newline));
          remaining = remaining.slice(newline + 1);
          newline = remaining.indexOf('\n');
        }
      }
      remaining += decoder.decode();
      if (remaining) await processLine(remaining);
      if (!lineNumber) interrupted = 'The file is empty.';
    } catch (error) {
      interrupted = error.message;
    } finally {
      setResult({ processed, errors, interrupted });
      setUploading(false);
      if (processed > 0) onComplete?.();
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <section className="card bulk-upload" aria-labelledby="admin-bulk-upload-title">
      <div className="bulk-upload__heading">
        <div>
          <h2 id="admin-bulk-upload-title" className="card__title">Bulk import organizations and users</h2>
          <p className="bulk-upload__hint">Use one pipe-delimited record per line: type, organization, first name, last name, email, points, reason, and password. New users require a password in the final field.</p>
        </div>
        <a className="bulk-upload__template" href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${template}\n`)}`} download="admin-import-template.txt">Download template</a>
      </div>
      <form className="bulk-upload__form" onSubmit={upload}>
        <label>Text file<input ref={inputRef} type="file" accept=".txt,text/plain" disabled={uploading} onChange={(event) => { setFile(event.target.files?.[0] || null); setResult(null); }} /></label>
        <button type="submit" disabled={!file || uploading}>{uploading ? 'Importing...' : 'Import file'}</button>
      </form>
      {result && <div className="bulk-upload__result" role={result.interrupted ? 'alert' : 'status'}>
        <p>Processed {result.processed} {result.processed === 1 ? 'record' : 'records'}.</p>
        {result.interrupted && <p>{result.interrupted}</p>}
        {result.errors.length > 0 && <table className="driver-management__table" aria-label="Lines with problems">
          <thead><tr><th scope="col">Line</th><th scope="col">Problem</th></tr></thead>
          <tbody>{result.errors.map((error) => <tr key={error.line}><td>{error.line}</td><td>{error.message}</td></tr>)}</tbody>
        </table>}
      </div>}
    </section>
  );
}