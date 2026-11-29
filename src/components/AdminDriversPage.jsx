import React, { useEffect, useMemo, useState } from 'react';
import AdminBulkUpload from './AdminBulkUpload.jsx';

const EMPTY_DRIVER = { firstName: '', lastName: '', email: '', password: '' };
const EMPTY_ORGANIZATION = { name: '', description: '', pointConversionRate: '0.01' };

export default function AdminDriversPage() {
  const [drivers, setDrivers] = useState([]);
  const [driverAssignments, setDriverAssignments] = useState({});
  const [sponsors, setSponsors] = useState([]);
  const [sponsorOrganizations, setSponsorOrganizations] = useState([]);
  const [sponsorAssignments, setSponsorAssignments] = useState({});
  const [roleSelections, setRoleSelections] = useState({});
  const [sponsorSearch, setSponsorSearch] = useState('');
  const [sponsorsLoading, setSponsorsLoading] = useState(true);
  const [sponsorsError, setSponsorsError] = useState('');
  const [sponsorOrganizationsLoading, setSponsorOrganizationsLoading] = useState(true);
  const [sponsorOrganizationsError, setSponsorOrganizationsError] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [importVersion, setImportVersion] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newDriver, setNewDriver] = useState(EMPTY_DRIVER);
  const [newOrganization, setNewOrganization] = useState(EMPTY_ORGANIZATION);
  const [editingId, setEditingId] = useState(null);
  const [editDriver, setEditDriver] = useState(null);
  const [saving, setSaving] = useState(false);
  const [resettingId, setResettingId] = useState(null);
  const [resetPassword, setResetPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [editingSponsorId, setEditingSponsorId] = useState(null);
  const [editSponsor, setEditSponsor] = useState(null);
  const [resettingSponsorId, setResettingSponsorId] = useState(null);
  const [sponsorPassword, setSponsorPassword] = useState('');
  const [confirmSponsorPassword, setConfirmSponsorPassword] = useState('');

  const loadDrivers = async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/drivers', { credentials: 'include' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to load drivers.');
      setDrivers(data.drivers);
      setDriverAssignments(Object.fromEntries(
        data.drivers.map((driver) => [driver.id, driver.sponsorId == null ? '' : String(driver.sponsorId)]),
      ));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadDrivers(); }, [importVersion]);

  useEffect(() => {
    const loadSponsors = async () => {
      try {
        const response = await fetch('/api/admin/sponsors', { credentials: 'include' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Unable to load sponsor accounts.');
        setSponsors(data.sponsors);
      } catch (requestError) {
        setSponsorsError(requestError.message);
      } finally {
        setSponsorsLoading(false);
      }
    };
    loadSponsors();
  }, [importVersion]);

  useEffect(() => {
    const loadSponsorOrganizations = async () => {
      try {
        const response = await fetch('/api/admin/sponsor-links', { credentials: 'include' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Unable to load sponsor organizations.');
        setSponsorOrganizations(data.sponsors);
        setSponsorAssignments(Object.fromEntries(
          data.sponsorUsers.map((sponsor) => [sponsor.user_id, sponsor.sponsor_id == null ? '' : String(sponsor.sponsor_id)]),
        ));
      } catch (requestError) {
        setSponsorOrganizationsError(requestError.message);
      } finally {
        setSponsorOrganizationsLoading(false);
      }
    };
    loadSponsorOrganizations();
  }, [importVersion]);

  const filteredSponsors = useMemo(() => {
    const query = sponsorSearch.trim().toLowerCase();
    if (!query) return sponsors;
    return sponsors.filter((sponsor) => [sponsor.firstName, sponsor.lastName, sponsor.email, sponsor.affiliation]
      .some((value) => String(value ?? '').toLowerCase().includes(query)));
  }, [sponsors, sponsorSearch]);

  const filteredDrivers = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return drivers;
    return drivers.filter((driver) => [driver.firstName, driver.lastName, driver.email]
      .some((value) => value.toLowerCase().includes(query)));
  }, [drivers, search]);

  const updateNewDriver = (event) => {
    const { name, value } = event.target;
    setNewDriver((current) => ({ ...current, [name]: value }));
  };

  const updateNewOrganization = (event) => {
    const { name, value } = event.target;
    setNewOrganization((current) => ({ ...current, [name]: value }));
  };

  // Adds a sponsor company so it can be picked in the driver and sponsor
  // affiliation dropdowns right away.
  const createOrganization = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/sponsor-organizations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(newOrganization),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to create the sponsor organization.');
      setSponsorOrganizations((current) => [...current, data.sponsor]
        .sort((a, b) => a.name.localeCompare(b.name)));
      setNewOrganization(EMPTY_ORGANIZATION);
      setNotice(data.message || `Sponsor organization ${data.sponsor.name} created.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const createUser = async (event) => {
    event.preventDefault();
    const role = event.nativeEvent.submitter?.value || 'driver';
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...newDriver, role }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to create the user account.');
      if (data.user.role === 'driver') setDrivers((current) => [{ ...data.user, totalPoints: 0 }, ...current]);
      if (data.user.role === 'sponsor') {
        setSponsors((current) => [{ ...data.user, affiliation: null }, ...current]);
        setSponsorAssignments((current) => ({ ...current, [data.user.id]: '' }));
      }
      setNewDriver(EMPTY_DRIVER);
      setNotice(`${role[0].toUpperCase()}${role.slice(1)} account created.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const changeUserRole = async (user, currentRole, role) => {
    setRoleSelections((current) => ({ ...current, [user.id]: role }));
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/admin/users/${user.id}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ role }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to update the user role.');

      if (currentRole === 'driver') {
        setDrivers((current) => current.filter((entry) => entry.id !== user.id));
        setDriverAssignments((current) => {
          const next = { ...current };
          delete next[user.id];
          return next;
        });
        setSponsors((current) => [{ ...user, affiliation: null }, ...current]);
        setSponsorAssignments((current) => ({ ...current, [user.id]: '' }));
        setNotice('User changed to sponsor.');
      } else {
        setSponsors((current) => current.filter((entry) => entry.id !== user.id));
        setSponsorAssignments((current) => {
          const next = { ...current };
          delete next[user.id];
          return next;
        });
        setDrivers((current) => [{ ...user, affiliation: null, sponsorId: null }, ...current]);
        setDriverAssignments((current) => ({ ...current, [user.id]: '' }));
        setNotice('User changed to driver.');
        await loadDrivers();
      }
      setRoleSelections((current) => {
        const next = { ...current };
        delete next[user.id];
        return next;
      });
    } catch (requestError) {
      setRoleSelections((current) => ({ ...current, [user.id]: currentRole }));
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (driver) => {
    setResettingId(null);
    setResetPassword('');
    setConfirmPassword('');
    setEditingId(driver.id);
    setEditDriver({ firstName: driver.firstName, lastName: driver.lastName, email: driver.email });
    setError('');
    setNotice('');
  };

  const saveEdit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`/api/admin/drivers/${editingId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(editDriver),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to update the driver.');
      setDrivers((current) => current.map((driver) => driver.id === data.driver.id ? { ...driver, ...data.driver } : driver));
      setEditingId(null);
      setEditDriver(null);
      setNotice('Driver account updated.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteDriver = async (driver) => {
    if (!window.confirm(`Delete ${driver.firstName} ${driver.lastName}'s account and their applications, orders, point history, and notifications? This cannot be undone.`)) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/admin/drivers/${driver.id}`, { method: 'DELETE', credentials: 'include' });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Unable to delete the driver.');
      }
      setDrivers((current) => current.filter((entry) => entry.id !== driver.id));
      setNotice('Driver account deleted.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const resetDriverPassword = async (event, driver) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (resetPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!window.confirm(`Reset ${driver.firstName} ${driver.lastName}'s password?`)) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/drivers/${driver.id}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password: resetPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to reset the password.');
      setResettingId(null);
      setResetPassword('');
      setConfirmPassword('');
      setNotice(`Password reset for ${driver.firstName} ${driver.lastName}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const beginSponsorEdit = (sponsor) => {
    setResettingSponsorId(null);
    setSponsorPassword('');
    setConfirmSponsorPassword('');
    setEditingSponsorId(sponsor.id);
    setEditSponsor({ firstName: sponsor.firstName, lastName: sponsor.lastName, email: sponsor.email });
    setError('');
    setNotice('');
  };

  const saveSponsorEdit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`/api/admin/sponsors/${editingSponsorId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(editSponsor),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to update the sponsor.');
      setSponsors((current) => current.map((sponsor) => sponsor.id === data.sponsor.id ? data.sponsor : sponsor));
      setEditingSponsorId(null);
      setEditSponsor(null);
      setNotice('Sponsor account updated.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const saveSponsorAssignment = async (sponsor, selectedSponsorId, previousSponsorId) => {
    const sponsorId = selectedSponsorId || null;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/admin/sponsor-links/${sponsor.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ sponsorId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to save the sponsor organization.');
      const organization = sponsorOrganizations.find((entry) => String(entry.sponsor_id) === String(sponsorId));
      setSponsors((current) => current.map((entry) => entry.id === sponsor.id
        ? { ...entry, affiliation: organization?.name || null }
        : entry));
      setNotice(data.message);
    } catch (requestError) {
      setSponsorAssignments((current) => ({ ...current, [sponsor.id]: previousSponsorId }));
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const saveDriverAssignment = async (driver, selectedSponsorId) => {
    const previousSponsorId = driverAssignments[driver.id] ?? '';
    setDriverAssignments((current) => ({ ...current, [driver.id]: selectedSponsorId }));
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/admin/drivers/${driver.id}/affiliation`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ sponsorId: selectedSponsorId || null }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to save the driver affiliation.');
      const organization = sponsorOrganizations.find((entry) => String(entry.sponsor_id) === selectedSponsorId);
      setDrivers((current) => current.map((entry) => entry.id === driver.id
        ? { ...entry, affiliation: organization?.name || null, sponsorId: selectedSponsorId || null }
        : entry));
      setNotice(data.message);
      await loadDrivers();
    } catch (requestError) {
      setDriverAssignments((current) => ({ ...current, [driver.id]: previousSponsorId }));
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteSponsor = async (sponsor) => {
    if (!window.confirm(`Delete ${sponsor.firstName} ${sponsor.lastName}'s account? This cannot be undone.`)) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/admin/sponsors/${sponsor.id}`, { method: 'DELETE', credentials: 'include' });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.message || 'Unable to delete the sponsor.');
      }
      setSponsors((current) => current.filter((entry) => entry.id !== sponsor.id));
      setNotice('Sponsor account deleted.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const resetSponsorPassword = async (event, sponsor) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (sponsorPassword !== confirmSponsorPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!window.confirm(`Reset ${sponsor.firstName} ${sponsor.lastName}'s password?`)) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/sponsors/${sponsor.id}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password: sponsorPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to reset the password.');
      setResettingSponsorId(null);
      setSponsorPassword('');
      setConfirmSponsorPassword('');
      setNotice(`Password reset for ${sponsor.firstName} ${sponsor.lastName}.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="admin-drivers-page">
      <section className="admin-drivers-page__intro">
        <div>
          <p className="admin-home-page__eyebrow">Administration</p>
          <h1>User accounts</h1>
          <p>View sponsor affiliations and manage driver, admin, and sponsor accounts.</p>
        </div>
      </section>

      {error && <p className="admin-drivers-page__message admin-drivers-page__message--error" role="alert">{error}</p>}
      {notice && <p className="admin-drivers-page__message admin-drivers-page__message--success" role="status">{notice}</p>}

      <AdminBulkUpload onComplete={() => setImportVersion((version) => version + 1)} />

      <section className="admin-driver-create card">
        <h2 className="card__title">Create New User Account</h2>
        <form className="admin-driver-form admin-driver-form--user" onSubmit={createUser}>
          <label>First name<input name="firstName" value={newDriver.firstName} onChange={updateNewDriver} required /></label>
          <label>Last name<input name="lastName" value={newDriver.lastName} onChange={updateNewDriver} required /></label>
          <label>Email address<input type="email" name="email" value={newDriver.email} onChange={updateNewDriver} required /></label>
          <label>Temporary password<input type="password" name="password" value={newDriver.password} onChange={updateNewDriver} minLength="8" autoComplete="new-password" required /></label>
          <div className="admin-driver-form__actions">
            <button type="submit" value="driver" disabled={saving}>{saving ? 'Saving...' : 'Create Driver User'}</button>
            <button type="submit" value="admin" disabled={saving}>{saving ? 'Saving...' : 'Create Admin User'}</button>
            <button type="submit" value="sponsor" disabled={saving}>{saving ? 'Saving...' : 'Create Sponsor User'}</button>
          </div>
        </form>
      </section>

      <section className="admin-driver-create card" aria-labelledby="organization-create-title">
        <h2 className="card__title" id="organization-create-title">Create Sponsor Organization</h2>
        <p className="admin-organization-create__hint">
          A sponsor organization is the company drivers and sponsor users belong to. After you create one,
          pick it in the Sponsor affiliation column below.
        </p>
        <form className="admin-driver-form admin-driver-form--organization" onSubmit={createOrganization}>
          <label>Organization name<input name="name" value={newOrganization.name} onChange={updateNewOrganization} maxLength="255" required /></label>
          <label>Description (optional)<input name="description" value={newOrganization.description} onChange={updateNewOrganization} maxLength="2000" /></label>
          <label>Dollar value per point<input type="number" name="pointConversionRate" value={newOrganization.pointConversionRate} onChange={updateNewOrganization} min="0.0001" step="0.0001" required /></label>
          <button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Organization'}</button>
        </form>
      </section>

      <section className="admin-driver-list card" aria-labelledby="driver-list-title">
        <div className="admin-driver-list__header">
          <div className="admin-driver-list__title">
            <h2 className="card__title" id="driver-list-title">Drivers</h2>
            <span className="admin-account-count">{drivers.length}</span>
          </div>
          <div className="admin-driver-list__tools">
            <a className="admin-driver-export" href="/api/admin/drivers.csv" download>Download CSV</a>
            <label className="admin-driver-list__search">Search drivers<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or email" /></label>
          </div>
        </div>

        {loading ? <p className="purchases-card__empty">Loading drivers...</p> : filteredDrivers.length === 0 ? (
          <p className="purchases-card__empty">No driver accounts match your search.</p>
        ) : (
          <div className="admin-driver-list__table-wrap">
            <table className="admin-driver-table">
              <thead><tr><th>Driver</th><th>Email</th><th>Sponsor affiliation</th><th>Total points</th><th>Joined</th><th className="admin-driver-table__role-heading">Account type</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{filteredDrivers.map((driver) => resettingId === driver.id ? (
                <tr key={driver.id} className="admin-driver-table__edit-row"><td colSpan="7">
                  <form className="admin-driver-edit" onSubmit={(event) => resetDriverPassword(event, driver)}>
                    <span>Reset password for {driver.firstName} {driver.lastName}</span>
                    <label>New password<input type="password" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} minLength="8" autoComplete="new-password" disabled={saving} required autoFocus /></label>
                    <label>Confirm password<input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength="8" autoComplete="new-password" disabled={saving} required /></label>
                    <button type="submit" disabled={saving}>{saving ? 'Resetting...' : 'Reset password'}</button>
                    <button type="button" className="admin-driver-button--secondary" disabled={saving} onClick={() => { setResettingId(null); setResetPassword(''); setConfirmPassword(''); }}>Cancel</button>
                  </form>
                </td></tr>
              ) : editingId === driver.id ? (
                <tr key={driver.id} className="admin-driver-table__edit-row"><td colSpan="7">
                  <form className="admin-driver-edit" onSubmit={saveEdit}>
                    <label>First name<input value={editDriver.firstName} onChange={(event) => setEditDriver((current) => ({ ...current, firstName: event.target.value }))} required /></label>
                    <label>Last name<input value={editDriver.lastName} onChange={(event) => setEditDriver((current) => ({ ...current, lastName: event.target.value }))} required /></label>
                    <label>Email<input type="email" value={editDriver.email} onChange={(event) => setEditDriver((current) => ({ ...current, email: event.target.value }))} required /></label>
                    <button type="submit" disabled={saving}>Save</button>
                    <button type="button" className="admin-driver-button--secondary" onClick={() => { setEditingId(null); setEditDriver(null); }}>Cancel</button>
                  </form>
                </td></tr>
              ) : (
                <tr key={driver.id}>
                  <td>{driver.firstName} {driver.lastName}</td>
                  <td>{driver.email}</td>
                  <td>
                    <label>
                      <span className="sr-only">Sponsor affiliation for {driver.firstName} {driver.lastName}</span>
                      <select
                        value={driverAssignments[driver.id] ?? ''}
                        onChange={(event) => saveDriverAssignment(driver, event.target.value)}
                        disabled={saving || sponsorOrganizationsLoading || Boolean(sponsorOrganizationsError)}
                      >
                        <option value="">No sponsor affiliation</option>
                        {sponsorOrganizations.map((organization) => (
                          <option key={organization.sponsor_id} value={organization.sponsor_id}>{organization.name}</option>
                        ))}
                      </select>
                    </label>
                  </td>
                  <td>{driver.totalPoints == null ? '—' : Number(driver.totalPoints).toLocaleString()}</td>
                  <td>{driver.createdAt ? new Date(driver.createdAt).toLocaleDateString() : '—'}</td>
                  <td className="admin-driver-table__role">
                    <label className="admin-driver-role">
                      <span className="sr-only">Account type for {driver.firstName} {driver.lastName}</span>
                      <select value={roleSelections[driver.id] ?? 'driver'} onChange={(event) => changeUserRole(driver, 'driver', event.target.value)} disabled={saving}>
                        <option value="driver">Driver</option>
                        <option value="sponsor">Sponsor</option>
                      </select>
                    </label>
                  </td>
                  <td className="admin-driver-table__actions">
                    <button type="button" onClick={() => beginEdit(driver)} disabled={saving}>Edit</button><button type="button" disabled={saving} onClick={() => { setEditingId(null); setEditDriver(null); setResettingId(driver.id); setResetPassword(''); setConfirmPassword(''); setError(''); setNotice(''); }}>Reset password</button><button type="button" className="admin-driver-button--delete" onClick={() => deleteDriver(driver)} disabled={saving}>Delete</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
      <section className="admin-driver-list card" aria-labelledby="sponsor-list-title">
        <div className="admin-driver-list__header">
          <div className="admin-driver-list__title">
            <h2 className="card__title" id="sponsor-list-title">Sponsors</h2>
            <span className="admin-account-count">{sponsors.length}</span>
          </div>
          <label className="admin-driver-list__search">Search sponsors<input type="search" value={sponsorSearch} onChange={(event) => setSponsorSearch(event.target.value)} placeholder="Organization, contact, or email" /></label>
        </div>

        {sponsorsLoading ? <p className="purchases-card__empty">Loading sponsor users...</p> : sponsorsError ? (
          <p className="admin-drivers-page__message admin-drivers-page__message--error" role="alert">{sponsorsError}</p>
        ) : filteredSponsors.length === 0 ? (
          <p className="purchases-card__empty">No sponsors match your search.</p>
        ) : (
          <div className="admin-driver-list__table-wrap">
            <table className="admin-driver-table">
              <thead><tr><th>Sponsor user</th><th>Email</th><th>Sponsor affiliation</th><th>Joined</th><th className="admin-driver-table__role-heading">Account type</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{filteredSponsors.map((sponsor) => resettingSponsorId === sponsor.id ? (
                <tr key={sponsor.id} className="admin-driver-table__edit-row"><td colSpan="6">
                  <form className="admin-driver-edit" onSubmit={(event) => resetSponsorPassword(event, sponsor)}>
                    <span>Reset password for {sponsor.firstName} {sponsor.lastName}</span>
                    <label>New password<input type="password" value={sponsorPassword} onChange={(event) => setSponsorPassword(event.target.value)} minLength="8" autoComplete="new-password" disabled={saving} required autoFocus /></label>
                    <label>Confirm password<input type="password" value={confirmSponsorPassword} onChange={(event) => setConfirmSponsorPassword(event.target.value)} minLength="8" autoComplete="new-password" disabled={saving} required /></label>
                    <button type="submit" disabled={saving}>{saving ? 'Resetting...' : 'Reset password'}</button>
                    <button type="button" className="admin-driver-button--secondary" disabled={saving} onClick={() => { setResettingSponsorId(null); setSponsorPassword(''); setConfirmSponsorPassword(''); }}>Cancel</button>
                  </form>
                </td></tr>
              ) : editingSponsorId === sponsor.id ? (
                <tr key={sponsor.id} className="admin-driver-table__edit-row"><td colSpan="6">
                  <form className="admin-driver-edit" onSubmit={saveSponsorEdit}>
                    <label>First name<input value={editSponsor.firstName} onChange={(event) => setEditSponsor((current) => ({ ...current, firstName: event.target.value }))} required /></label>
                    <label>Last name<input value={editSponsor.lastName} onChange={(event) => setEditSponsor((current) => ({ ...current, lastName: event.target.value }))} required /></label>
                    <label>Email<input type="email" value={editSponsor.email} onChange={(event) => setEditSponsor((current) => ({ ...current, email: event.target.value }))} required /></label>
                    <button type="submit" disabled={saving}>Save</button>
                    <button type="button" className="admin-driver-button--secondary" onClick={() => { setEditingSponsorId(null); setEditSponsor(null); }}>Cancel</button>
                  </form>
                </td></tr>
              ) : (
                <tr key={sponsor.id}>
                  <td>{sponsor.firstName} {sponsor.lastName}</td>
                  <td>{sponsor.email}</td>
                  <td>
                    <label>
                      <span className="sr-only">Organization for {sponsor.firstName} {sponsor.lastName}</span>
                      <select
                        value={sponsorAssignments[sponsor.id] ?? ''}
                        onChange={(event) => {
                          const previousSponsorId = sponsorAssignments[sponsor.id] ?? '';
                          const sponsorId = event.target.value;
                          setSponsorAssignments((current) => ({ ...current, [sponsor.id]: sponsorId }));
                          saveSponsorAssignment(sponsor, sponsorId, previousSponsorId);
                        }}
                        disabled={saving || sponsorOrganizationsLoading || Boolean(sponsorOrganizationsError)}
                      >
                        <option value="">No organization linked</option>
                        {sponsorOrganizations.map((organization) => (
                          <option key={organization.sponsor_id} value={organization.sponsor_id}>{organization.name}</option>
                        ))}
                      </select>
                    </label>
                  </td>
                  <td>{sponsor.createdAt ? new Date(sponsor.createdAt).toLocaleDateString() : '—'}</td>
                  <td className="admin-driver-table__role">
                    <label className="admin-driver-role">
                      <span className="sr-only">Account type for {sponsor.firstName} {sponsor.lastName}</span>
                      <select value={roleSelections[sponsor.id] ?? 'sponsor'} onChange={(event) => changeUserRole(sponsor, 'sponsor', event.target.value)} disabled={saving}>
                        <option value="driver">Driver</option>
                        <option value="sponsor">Sponsor</option>
                      </select>
                    </label>
                  </td>
                  <td className="admin-driver-table__actions">
                    <button type="button" onClick={() => beginSponsorEdit(sponsor)} disabled={saving}>Edit</button>
                    <button type="button" disabled={saving} onClick={() => { setEditingSponsorId(null); setEditSponsor(null); setResettingSponsorId(sponsor.id); setSponsorPassword(''); setConfirmSponsorPassword(''); setError(''); setNotice(''); }}>Reset password</button>
                    <button type="button" className="admin-driver-button--delete" onClick={() => deleteSponsor(sponsor)} disabled={saving}>Delete</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {sponsorOrganizationsLoading && <p className="admin-sponsor-links__state">Loading sponsor organizations...</p>}
        {sponsorOrganizationsError && <p className="admin-sponsor-links__state admin-sponsor-links__state--error" role="alert">{sponsorOrganizationsError}</p>}
      </section>
    </main>
  );
}
