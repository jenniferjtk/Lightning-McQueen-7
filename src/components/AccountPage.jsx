import React, { useEffect, useState } from 'react';

export default function AccountPage({ user, sponsors = [], points = 0, onProfileUpdate, roleOverride = null, readOnly = false }) {
  const isDriver = (roleOverride || user?.role) === 'driver';
  const isSponsor = (roleOverride || user?.role) === 'sponsor';
  const [form, setForm] = useState({
    firstName: user?.firstName || '',
    lastName: user?.lastName || '',
    email: user?.email || '',
    phone: user?.phone || '',
    sponsorName: user?.sponsorName || '',
    streetAddress: user?.streetAddress || '',
    city: user?.city || '',
    state: user?.state || '',
    zipCode: user?.zipCode || '',
    country: user?.country || 'United States',
  });
  const [saved, setSaved] = useState(false);
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [activeTab, setActiveTab] = useState('account');
  const [passwordForm, setPasswordForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [sponsorDrivers, setSponsorDrivers] = useState([]);
  const [sponsorDriversLoading, setSponsorDriversLoading] = useState(false);
  const [sponsorDriversError, setSponsorDriversError] = useState('');
  const [sponsorLinked, setSponsorLinked] = useState(true);
  const [shippingLoading, setShippingLoading] = useState(false);
  const [shippingSaving, setShippingSaving] = useState(false);
  const [shippingMessage, setShippingMessage] = useState('');
  const [shippingError, setShippingError] = useState('');
  const [notificationPreferences, setNotificationPreferences] = useState({
    orderAlerts: true,
    sponsorAlerts: true,
    pointAlerts: true,
  });
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState('');
  const [notificationError, setNotificationError] = useState('');

  // Phone isn't part of the login session's user, so keep whatever the
  // account lookup below loaded when the user object changes.
  useEffect(() => {
    setForm((current) => ({
      firstName: user?.firstName || '',
      lastName: user?.lastName || '',
      email: user?.email || '',
      phone: user?.phone ?? current.phone ?? '',
      sponsorName: user?.sponsorName || '',
      streetAddress: user?.streetAddress || '',
      city: user?.city || '',
      state: user?.state || '',
      zipCode: user?.zipCode || '',
      country: user?.country || 'United States',
    }));
  }, [user]);

  // The saved name, email, and phone from the database, so the form shows
  // what will still be there after logging out.
  useEffect(() => {
    if (readOnly) return undefined;
    let cancelled = false;
    fetch('/api/account', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.account) throw new Error(data.message || 'Unable to load your account.');
        if (!cancelled) setForm((current) => ({ ...current, ...data.account }));
      })
      .catch((requestError) => {
        if (!cancelled) setAccountError(requestError.message);
      });
    return () => { cancelled = true; };
  }, [readOnly]);

  useEffect(() => {
    if (!isDriver || readOnly) return undefined;
    let cancelled = false;
    setShippingLoading(true);
    setShippingError('');
    fetch('/api/driver/shipping-address', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Unable to load your shipping address.');
        return data.address;
      })
      .then((address) => {
        if (!cancelled && address) setForm((current) => ({ ...current, ...address }));
      })
      .catch((requestError) => { if (!cancelled) setShippingError(requestError.message); })
      .finally(() => { if (!cancelled) setShippingLoading(false); });
    return () => { cancelled = true; };
  }, [isDriver, readOnly, user?.id]);

  useEffect(() => {
    if (!isSponsor) return undefined;
    let cancelled = false;
    setSponsorDriversLoading(true);
    setSponsorDriversError('');
    fetch('/api/sponsor/drivers', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Unable to load drivers.');
        if (!cancelled) {
          setSponsorDrivers(data.drivers || []);
          setSponsorLinked(data.sponsorLinked);
        }
      })
      .catch((error) => {
        if (!cancelled) setSponsorDriversError(error.message);
      })
      .finally(() => {
        if (!cancelled) setSponsorDriversLoading(false);
      });
    return () => { cancelled = true; };
  }, [isSponsor]);

  useEffect(() => {
    if (!isDriver || readOnly) return undefined;
    let cancelled = false;
    setNotificationLoading(true);
    setNotificationError('');
    fetch('/api/driver/notification-preferences', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Unable to load notification preferences.');
        return data.preferences;
      })
      .then((preferences) => {
        if (!cancelled && preferences) setNotificationPreferences({
          orderAlerts: preferences.orderAlerts !== false,
          sponsorAlerts: preferences.sponsorAlerts !== false,
          pointAlerts: preferences.pointAlerts !== false,
        });
      })
      .catch((error) => { if (!cancelled) setNotificationError(error.message); })
      .finally(() => { if (!cancelled) setNotificationLoading(false); });
    return () => { cancelled = true; };
  }, [isDriver, readOnly, user?.id]);

  const updateField = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setSaved(false);
  };

  const updateNotificationPreference = (event) => {
    const { name, checked } = event.target;
    setNotificationPreferences((current) => ({ ...current, [name]: checked }));
    setNotificationMessage('');
  };

  // Saves to the server first; the page only says "Account updated." once
  // the change is stored, so it's still there after logging back in.
  const submit = async (event) => {
    event.preventDefault();
    setSaved(false);
    setAccountError('');
    setAccountSaving(true);
    try {
      const response = await fetch('/api/account', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName: form.firstName, lastName: form.lastName, email: form.email, phone: form.phone }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.account) throw new Error(data.message || 'Unable to save your account.');
      onProfileUpdate?.({ ...user, ...data.account });
      setForm((current) => ({ ...current, ...data.account }));
      setSaved(true);
    } catch (requestError) {
      setAccountError(requestError.message);
    } finally {
      setAccountSaving(false);
    }
  };

  const saveShippingAddress = async () => {
    setShippingSaving(true);
    setShippingError('');
    setShippingMessage('');
    try {
      const response = await fetch('/api/driver/shipping-address', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streetAddress: form.streetAddress,
          city: form.city,
          state: form.state,
          zipCode: form.zipCode,
          country: form.country,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Unable to save your shipping address.');
      setForm((current) => ({ ...current, ...data.address }));
      setShippingMessage('Shipping address saved. It will be used in the Catalog too.');
    } catch (requestError) {
      setShippingError(requestError.message);
    } finally {
      setShippingSaving(false);
    }
  };

  const changePassword = async (event) => {
    event.preventDefault();
    setPasswordMessage('');
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setPasswordError(true);
      setPasswordMessage('New passwords do not match.');
      return;
    }

    setPasswordSaving(true);
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: passwordForm.currentPassword,
          newPassword: passwordForm.newPassword,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to update your password.');
      setPasswordError(false);
      setPasswordMessage('Your password has been changed successfully.');
      setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (error) {
      setPasswordError(true);
      setPasswordMessage(error.message);
    } finally {
      setPasswordSaving(false);
    }
  };

  const saveNotificationPreferences = async (event) => {
    event.preventDefault();
    setNotificationSaving(true);
    setNotificationMessage('');
    setNotificationError('');
    try {
      const response = await fetch('/api/driver/notification-preferences', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(notificationPreferences),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Unable to save notification preferences.');
      setNotificationPreferences(data.preferences);
      setNotificationMessage('Notification preferences saved.');
    } catch (error) {
      setNotificationError(error.message);
    } finally {
      setNotificationSaving(false);
    }
  };

  return (
    <main className="account-page">
      <section className="account-card">
        <div className="account-card__header">
          <div>
            <p className="account-card__eyebrow">{readOnly ? 'Preview account' : 'Edit account'}</p>
            <h1>{form.firstName || (isDriver ? 'Driver' : 'Account')} {form.lastName || ''}</h1>
          </div>
          <span className="account-card__badge">{readOnly ? 'Read only' : 'Active'}</span>
        </div>

        {readOnly && <p className="account-preview-note">This is your authenticated administrator account shown as a {isDriver ? 'driver' : 'sponsor'}.</p>}

        <div className="edit-account-form">
          {(isDriver || isSponsor) && <div className="account-tabs" role="tablist" aria-label="Account details">
            <button
              id="account-tab"
              type="button"
              role="tab"
              aria-selected={activeTab === 'account'}
              aria-controls="account-panel"
              className={activeTab === 'account' ? 'account-tabs__tab account-tabs__tab--active' : 'account-tabs__tab'}
              onClick={() => setActiveTab('account')}
            >
              Account information
            </button>
            {isSponsor && <button
              id="sponsor-drivers-tab"
              type="button"
              role="tab"
              aria-selected={activeTab === 'drivers'}
              aria-controls="sponsor-drivers-panel"
              className={activeTab === 'drivers' ? 'account-tabs__tab account-tabs__tab--active' : 'account-tabs__tab'}
              onClick={() => setActiveTab('drivers')}
            >
              Drivers
            </button>}
            {isDriver && <>
            <button
              id="shipping-tab"
              type="button"
              role="tab"
              aria-selected={activeTab === 'shipping'}
              aria-controls="shipping-panel"
              className={activeTab === 'shipping' ? 'account-tabs__tab account-tabs__tab--active' : 'account-tabs__tab'}
              onClick={() => setActiveTab('shipping')}
            >
              Shipping address
            </button>
            <button
              id="points-tab"
              type="button"
              role="tab"
              aria-selected={activeTab === 'points'}
              aria-controls="points-panel"
              className={activeTab === 'points' ? 'account-tabs__tab account-tabs__tab--active' : 'account-tabs__tab'}
              onClick={() => setActiveTab('points')}
            >
              Points
            </button>
            {!readOnly && <button
              id="notifications-tab"
              type="button"
              role="tab"
              aria-selected={activeTab === 'notifications'}
              aria-controls="notifications-panel"
              className={activeTab === 'notifications' ? 'account-tabs__tab account-tabs__tab--active' : 'account-tabs__tab'}
              onClick={() => setActiveTab('notifications')}
            >
              Notifications
            </button>}
            </>}
          </div>}

          <div
            id="account-panel"
            role={isDriver || isSponsor ? 'tabpanel' : undefined}
            aria-labelledby={isDriver || isSponsor ? 'account-tab' : undefined}
            hidden={(isDriver || isSponsor) && activeTab !== 'account'}
            className="edit-account-form__group"
          >
            <h2>Account information</h2>
            <div className="edit-account-form__row">
              <label>
                First name
                <input name="firstName" value={form.firstName} onChange={updateField} disabled={readOnly} />
              </label>
              <label>
                Last name
                <input name="lastName" value={form.lastName} onChange={updateField} disabled={readOnly} />
              </label>
            </div>

            <label>
              Email address
              <input type="email" name="email" value={form.email} onChange={updateField} disabled={readOnly} />
            </label>

            <label>
              Phone number
              <input type="tel" name="phone" value={form.phone} onChange={updateField} placeholder="(555) 123-4567" autoComplete="tel" disabled={readOnly} />
            </label>

            {isDriver && (sponsors.length > 1 ? (
              <div className="account-sponsors">
                <p className="account-sponsors__label">Sponsors</p>
                <ul>
                  {sponsors.map((sponsor) => <li key={sponsor.id}>{sponsor.name}</li>)}
                </ul>
              </div>
            ) : sponsors.length === 1 ? (
              <label>
                Sponsor
                <input value={sponsors[0].name} readOnly />
              </label>
            ) : <p className="account-sponsors__label">Sponsor: {form.sponsorName || 'No sponsor yet'}</p>)}

            <form className="password-change" onSubmit={changePassword}>
              <h3>Change password</h3>
              <label>
                Current password
                <input
                  type="password"
                  name="currentPassword"
                  value={passwordForm.currentPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })}
                  autoComplete="current-password"
                  required
                  disabled={readOnly}
                />
              </label>
              <div className="edit-account-form__row">
                <label>
                  New password
                  <input
                    type="password"
                    name="newPassword"
                    value={passwordForm.newPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                    autoComplete="new-password"
                    minLength={8}
                    required
                    disabled={readOnly}
                  />
                </label>
                <label>
                  Confirm new password
                  <input
                    type="password"
                    name="confirmPassword"
                    value={passwordForm.confirmPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                    autoComplete="new-password"
                    minLength={8}
                    required
                    disabled={readOnly}
                  />
                </label>
              </div>
              {passwordMessage && (
                <p className={passwordError ? 'password-change__message password-change__message--error' : 'password-change__message password-change__message--success'} role={passwordError ? 'alert' : 'status'}>
                  {passwordMessage}
                </p>
              )}
              <button className="edit-account-form__submit" type="submit" disabled={readOnly || passwordSaving}>
                {passwordSaving ? 'Updating password...' : 'Update password'}
              </button>
            </form>
          </div>

          {isDriver && <div
            id="shipping-panel"
            role="tabpanel"
            aria-labelledby="shipping-tab"
            hidden={activeTab !== 'shipping'}
            className="edit-account-form__group"
          >
            <h2>Shipping address</h2>
            {shippingLoading && <p role="status">Loading saved shipping address...</p>}
            <label>
              Street address
              <input name="streetAddress" value={form.streetAddress} onChange={updateField} placeholder="123 Main Street" disabled={readOnly} />
            </label>

            <div className="edit-account-form__row">
              <label>
                City
                <input name="city" value={form.city} onChange={updateField} placeholder="Clemson" disabled={readOnly} />
              </label>
              <label>
                State
                <input name="state" value={form.state} onChange={updateField} placeholder="SC" disabled={readOnly} />
              </label>
            </div>

            <div className="edit-account-form__row">
              <label>
                ZIP code
                <input name="zipCode" value={form.zipCode} onChange={updateField} placeholder="29631" disabled={readOnly} />
              </label>
              <label>
                Country
                <input name="country" value={form.country} onChange={updateField} placeholder="United States" disabled={readOnly} />
              </label>
            </div>
            {shippingError && <p role="alert" className="password-change__message password-change__message--error">{shippingError}</p>}
            {shippingMessage && <p role="status" className="password-change__message password-change__message--success">{shippingMessage}</p>}
            <button
              className="edit-account-form__submit"
              type="button"
              onClick={saveShippingAddress}
              disabled={readOnly || shippingLoading || shippingSaving}
            >
              {shippingSaving ? 'Saving address...' : 'Save shipping address'}
            </button>
          </div>}

          {isDriver && <section
            id="points-panel"
            role="tabpanel"
            aria-labelledby="points-tab"
            hidden={activeTab !== 'points'}
            className="edit-account-form__group account-points"
          >
            <h2>Points balance</h2>
            <p className="account-points__value" aria-label="Points balance">{Number(points || 0).toLocaleString()} <span>pts</span></p>
            {sponsors.length > 0 ? (
              <ul className="account-points__sponsors" aria-label="Points by sponsor">
                {sponsors.map((sponsor) => (
                  <li key={sponsor.id}>
                    <span>{sponsor.name}</span>
                    <strong>{Number(sponsor.points || 0).toLocaleString()} pts</strong>
                  </li>
                ))}
              </ul>
            ) : <p className="account-points__message">No approved sponsor balances yet.</p>}
          </section>}

          {isSponsor && <section
            id="sponsor-drivers-panel"
            role="tabpanel"
            aria-labelledby="sponsor-drivers-tab"
            hidden={activeTab !== 'drivers'}
            className="edit-account-form__group"
          >
            <h2>Drivers</h2>
            {sponsorDriversLoading ? (
              <p>Loading drivers...</p>
            ) : sponsorDriversError ? (
              <p role="alert">{sponsorDriversError}</p>
            ) : !sponsorLinked ? (
              <p>This sponsor account is not linked to a sponsor organization yet.</p>
            ) : sponsorDrivers.length === 0 ? (
              <p>No approved drivers yet.</p>
            ) : (
              <div className="admin-driver-list__table-wrap">
                <table className="admin-driver-table">
                  <thead>
                    <tr><th scope="col">Driver</th><th scope="col">Email</th><th scope="col">Joined</th></tr>
                  </thead>
                  <tbody>
                    {sponsorDrivers.map((driver) => (
                      <tr key={driver.id}>
                        <td>{driver.firstName} {driver.lastName}</td>
                        <td>{driver.email}</td>
                        <td>{driver.createdAt ? new Date(driver.createdAt).toLocaleDateString() : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>}

          {isDriver && !readOnly && <section
            id="notifications-panel"
            role="tabpanel"
            aria-labelledby="notifications-tab"
            hidden={activeTab !== 'notifications'}
            className="edit-account-form__group notification-preferences"
          >
            <h2>Notification preferences</h2>
            <p className="notification-preferences__intro">Choose which updates you want to receive.</p>
            {notificationLoading ? <p>Loading notification preferences...</p> : (
              <form className="notification-preferences__form" onSubmit={saveNotificationPreferences}>
                <label className="notification-preferences__toggle">
                  <span>
                    <strong>Order placed alerts</strong>
                    <small>Notify me when an order is placed.</small>
                  </span>
                  <input type="checkbox" name="orderAlerts" checked={notificationPreferences.orderAlerts} onChange={updateNotificationPreference} />
                </label>
                <label className="notification-preferences__toggle">
                  <span>
                    <strong>Sponsor alerts</strong>
                    <small>Suspensions and important sponsor messages.</small>
                  </span>
                  <input type="checkbox" name="sponsorAlerts" checked={notificationPreferences.sponsorAlerts} onChange={updateNotificationPreference} />
                </label>
                <label className="notification-preferences__toggle">
                  <span>
                    <strong>Point alerts</strong>
                    <small>Points added or removed from my balance.</small>
                  </span>
                  <input type="checkbox" name="pointAlerts" checked={notificationPreferences.pointAlerts} onChange={updateNotificationPreference} />
                </label>
                {notificationError && <p className="password-change__message password-change__message--error" role="alert">{notificationError}</p>}
                {notificationMessage && <p className="password-change__message password-change__message--success" role="status">{notificationMessage}</p>}
                <button className="edit-account-form__submit" type="submit" disabled={notificationSaving}>
                  {notificationSaving ? 'Saving preferences...' : 'Save notification preferences'}
                </button>
              </form>
            )}
          </section>}

          {saved && activeTab === 'account' && <p className="edit-account-form__success" role="status">Account updated.</p>}
          {accountError && activeTab === 'account' && <p className="edit-account-form__error" role="alert">{accountError}</p>}

          {activeTab === 'account' && (
            <div className="edit-account-form__actions">
              <button className="edit-account-form__submit" type="button" onClick={submit} disabled={readOnly || accountSaving}>{accountSaving ? 'Saving...' : 'Save account'}</button>
              <a className="edit-account-form__secondary" href="/">Back to dashboard</a>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
