import React, { useEffect, useState } from 'react';
import PointsCard from './PointsCard.jsx';
import ProfileCard from './ProfileCard.jsx';
import PointManagementPage from './PointManagementPage.jsx';
import CatalogPage from './CatalogPage.jsx';

export default function SponsorDriverPreview({ driverId, onClose }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [view, setView] = useState('dashboard');

  useEffect(() => {
    let active = true;
    fetch(`/api/sponsor/drivers/${driverId}/preview`, { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Unable to load this driver preview.');
        if (active) setPreview(data);
      })
      .catch((requestError) => { if (active) setError(requestError.message); });
    return () => { active = false; };
  }, [driverId]);

  const driver = preview?.driver;
  const sponsors = driver ? [{ id: driver.sponsorId, name: driver.sponsorName, points: driver.points }] : [];

  return (
    <div>
      <div className="driver-management-page">
        <div className="admin-view-preview">
          <div>
            <h2>Driver view</h2>
            <p>{driver ? `${driver.firstName} ${driver.lastName} - ${driver.sponsorName}` : 'Read-only preview'}</p>
          </div>
          <div className="admin-view-preview__actions">
            <button type="button" onClick={() => setView('dashboard')} aria-pressed={view === 'dashboard'}>Dashboard</button>
            <button type="button" onClick={() => setView('catalog')} aria-pressed={view === 'catalog'}>Catalog</button>
            <button type="button" onClick={() => setView('points')} aria-pressed={view === 'points'}>Point rules</button>
            <button type="button" onClick={onClose}>Exit preview</button>
          </div>
        </div>
      </div>
      {error ? <p role="alert">{error}</p> : !preview ? <p role="status">Loading driver preview...</p> : view === 'points' ? (
        <PointManagementPage user={{ role: 'driver' }} sponsors={sponsors} readOnly />
      ) : view === 'catalog' ? (
        <CatalogPage sponsors={sponsors} readOnly />
      ) : (
        <main className="dashboard" aria-label="Driver dashboard preview">
          <div className="dashboard__top">
            <div className="dashboard__points-column">
              <PointsCard points={driver.points} sponsors={sponsors} />
              <section className="card points-activity-card">
                <h2 className="card__title">Recent point updates</h2>
                {preview.entries.length === 0 ? <p className="points-activity-card__empty">No recent point changes yet.</p> : (
                  <ul className="points-activity-card__list">
                    {preview.entries.map((entry) => (
                      <li key={entry.id} className="points-activity-card__item">
                        <div><p className="points-activity-card__label">{entry.label}</p><p className="points-activity-card__date">{entry.date}</p></div>
                        <span className={entry.amount >= 0 ? 'points-activity-card__amount points-activity-card__amount--positive' : 'points-activity-card__amount points-activity-card__amount--negative'}>
                          {entry.amount >= 0 ? '+' : '-'}{Math.abs(entry.amount).toLocaleString()} pts
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
            <div className="dashboard__profile-column">
              <ProfileCard name={`${driver.firstName} ${driver.lastName}`} dateJoined={driver.dateJoined} sponsorName={driver.sponsorName} sponsors={sponsors} />
            </div>
          </div>
        </main>
      )}
    </div>
  );
}