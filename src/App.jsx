import React, { useCallback, useEffect, useState } from 'react';
import Navbar from './components/Navbar.jsx';
import ProfileCard from './components/ProfileCard.jsx';
import PointsCard from './components/PointsCard.jsx';
import PurchasesTable from './components/PurchasesTable.jsx';
import SavedItemsPanel from './components/SavedItemsPanel.jsx';
import AboutPage from './components/AboutPage.jsx';
import AccountPage from './components/AccountPage.jsx';
import PointManagementPage from './components/PointManagementPage.jsx';
import SponsorReportsPage from './components/SponsorReportsPage.jsx';
import AuditLogReport from './components/AuditLogReport.jsx';
import SponsorsPage from './components/SponsorsPage.jsx';
import MyApplicationPage from './components/MyApplicationPage.jsx';
import AdminHomePage from './components/AdminHomePage.jsx';
import AdminDriversPage from './components/AdminDriversPage.jsx';
import AdminSalesReportsPage from './components/AdminSalesReportsPage.jsx';
import SponsorConversionCard from './components/SponsorConversionCard.jsx';
import SponsorApplicationsPage from './components/SponsorApplicationsPage.jsx';
import SponsorDriversPage from './components/SponsorDriversPage.jsx';
import SponsorOrdersPage from './components/SponsorOrdersPage.jsx';
import SponsorBillingReport from './components/SponsorBillingReport.jsx';
import PointChangeReportForm from './components/PointChangeReportForm.jsx';
import {
  PointsGainedChart, PointsLostChart, PointsTrendChart, SponsorWeeklyPointsChart,
} from './components/PointCharts.jsx';
import SponsorCatalogPage from './components/SponsorCatalogPage.jsx';
import CatalogPage from './components/CatalogPage.jsx';
import SponsorPointsBacklog from './components/SponsorPointsBacklog.jsx';

const favoritesKey = (userId) => `driver-catalog-favorites-${userId}`;
const stockSnapshotKey = (userId) => `driver-catalog-stock-snapshot-${userId}`;
const restockNotificationsKey = (userId) => `driver-catalog-restock-notifications-${userId}`;

function readLocalJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

function formatNotificationDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

const emptyDriver = {
  name: '',
  dateJoined: '',
  sponsorName: '',
  sponsor: null,
  points: 0,
  balanceNotifications: [],
  recentPurchases: [],
  savedItems: [],
  sponsors: [],
};

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeTab, setActiveTab] = useState('purchases');
  const [pendingCount, setPendingCount] = useState(0);
  const [driverData, setDriverData] = useState(null);
  const [selectedDashboardSponsorId, setSelectedDashboardSponsorId] = useState(null);
  const [driverNotifications, setDriverNotifications] = useState([]);
  const [notificationRefresh, setNotificationRefresh] = useState(0);
  const [restockNotifications, setRestockNotifications] = useState([]);
  const [previewRole, setPreviewRole] = useState(null);
  const [selectedReport, setSelectedReport] = useState('sales');
  const [currentPage, setCurrentPage] = useState(() => {
    const pathname = window.location.pathname;
    if (pathname === '/about') return 'about';
    if (pathname === '/catalog') return 'catalog';
    if (pathname === '/account') return 'account';
    if (pathname === '/points') return 'points';
    if (pathname === '/reports') return 'reports';
    if (pathname === '/sponsors') return 'sponsors';
    if (pathname === '/application') return 'application';
    if (pathname === '/admin') return 'admin';
    if (pathname === '/admin/drivers') return 'drivers';
    if (pathname === '/admin/reports') return 'reports';
    if (pathname === '/sponsor/applications') return 'sponsor-applications';
    if (pathname === '/sponsor/drivers') return 'sponsor-drivers';
    if (pathname === '/sponsor/catalog') return 'sponsor-catalog';
    if (pathname === '/sponsor/orders') return 'sponsor-orders';
    return 'dashboard';
  });

  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => setUser(data?.user || null))
      .catch(() => setUser(null))
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    const pathMap = {
      dashboard: '/',
      about: '/about',
      catalog: '/catalog',
      account: '/account',
      points: '/points',
      reports: '/reports',
      sponsors: '/sponsors',
      application: '/application',
      admin: '/admin',
      drivers: '/admin/drivers',
      'sponsor-applications': '/sponsor/applications',
      'sponsor-drivers': '/sponsor/drivers',
      'sponsor-catalog': '/sponsor/catalog',
      'sponsor-orders': '/sponsor/orders',
    };
    const path = pathMap[currentPage] || '/';
    window.history.pushState({}, '', path);
  }, [currentPage]);

  // Sponsor nav badge: count of this sponsor's pending applications, loaded on
  // login and kept current by SponsorApplicationsPage after each decision.
  useEffect(() => {
    if (user?.role !== 'sponsor' || !user.sponsorId) {
      setPendingCount(0);
      return;
    }
    fetch('/api/applications?status=pending')
      .then((response) => response.ok ? response.json() : [])
      .then((rows) => setPendingCount(rows.length))
      .catch(() => setPendingCount(0));
  }, [user]);

  useEffect(() => {
    if (user?.role !== 'driver') {
      setDriverNotifications([]);
      setRestockNotifications([]);
      return;
    }
    let active = true;
    const loadNotifications = () => fetch('/api/driver/notifications', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || 'Unable to load notifications.');
        if (active) setDriverNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      })
      .catch(() => { if (active) setDriverNotifications([]); });
    loadNotifications();
    const timer = setInterval(loadNotifications, 30000);
    setRestockNotifications(readLocalJson(restockNotificationsKey(user.id), []));
    return () => { active = false; clearInterval(timer); };
  }, [user, notificationRefresh]);

  // Favorites are stored in this driver's browser. Poll each approved sponsor
  // catalog and notify only on an observed zero-to-positive stock transition.
  useEffect(() => {
    if (user?.role !== 'driver' || !driverData?.sponsors?.length) return undefined;
    let active = true;
    const checkFavoriteStock = async () => {
      const favoriteIds = new Set(readLocalJson(favoritesKey(user.id), []).map(String));
      const snapshots = readLocalJson(stockSnapshotKey(user.id), {});
      const nextSnapshots = { ...snapshots };
      const newNotifications = [];

      await Promise.all(driverData.sponsors.map(async (sponsor) => {
        try {
          const response = await fetch(`/api/sponsors/${sponsor.id}/catalog`, { credentials: 'include' });
          if (!response.ok) return;
          const data = await response.json();
          for (const product of Array.isArray(data.products) ? data.products : []) {
            if (!favoriteIds.has(String(product.productId))) continue;
            const key = `${sponsor.id}:${product.productId}`;
            const previousStock = nextSnapshots[key];
            const currentStock = product.stockQuantity == null ? null : Number(product.stockQuantity);
            if (previousStock === 0 && currentStock > 0) {
              newNotifications.push({
                id: `${key}:${Date.now()}`,
                sponsorId: sponsor.id,
                sponsorName: sponsor.name,
                productId: product.productId,
                productTitle: product.title,
              });
            }
            nextSnapshots[key] = currentStock;
          }
        } catch {
          // A temporary catalog outage should not interrupt dashboard use.
        }
      }));

      if (!active) return;
      try {
        localStorage.setItem(stockSnapshotKey(user.id), JSON.stringify(nextSnapshots));
        if (newNotifications.length) {
          setRestockNotifications((current) => {
            const updated = [...newNotifications, ...current].slice(0, 30);
            localStorage.setItem(restockNotificationsKey(user.id), JSON.stringify(updated));
            return updated;
          });
        }
      } catch {
        // Continue showing any notifications in memory if storage is unavailable.
      }
    };

    checkFavoriteStock();
    const timer = setInterval(checkFavoriteStock, 60000);
    return () => { active = false; clearInterval(timer); };
  }, [user, driverData?.sponsors]);

  useEffect(() => {
    if (!user || user.role !== 'driver') {
      setDriverData(null);
      return;
    }
    let active = true;
    fetch('/api/driver', { credentials: 'include' })
      .then(async (response) => (response.ok ? response.json() : null))
      .then(async (data) => {
        if (!data) return null;
        const [orderResult, sponsorValues] = await Promise.all([
          fetch('/api/orders', { credentials: 'include' })
            .then(async (response) => (response.ok ? response.json() : {}))
            .catch(() => ({})),
          Promise.all((data.sponsors || []).map(async (sponsor) => {
            try {
              const response = await fetch(`/api/sponsors/${sponsor.id}/catalog`, { credentials: 'include' });
              const catalog = response.ok ? await response.json() : {};
              return {
                ...sponsor,
                points: catalog.pointBalance == null ? Number(sponsor.points || 0) : Number(catalog.pointBalance),
                pointConversionRate: catalog.pointConversionRate == null
                  ? sponsor.pointConversionRate
                  : Number(catalog.pointConversionRate),
              };
            } catch {
              return sponsor;
            }
          })),
        ]);
        const purchases = (Array.isArray(orderResult.orders) ? orderResult.orders : [])
          .filter((order) => order.status !== 'canceled')
          .map((order) => ({
            id: order.orderId,
            item: order.productTitle,
            date: order.createdAt,
            points: Number(order.pointCost),
          }));
        if (active) setDriverData({
          ...data,
          sponsors: sponsorValues,
          points: sponsorValues.length
            ? sponsorValues.reduce((total, sponsor) => total + Number(sponsor.points || 0), 0)
            : Number(data.points || 0),
          recentPurchases: purchases,
        });
      })
      .catch(() => { if (active) setDriverData(null); })
    return () => { active = false; };
  }, [user]);

  const handlePendingCountChange = useCallback((count) => setPendingCount(count), []);

  const dismissDriverNotification = async (notificationId) => {
    const response = await fetch(`/api/driver/notifications/${notificationId}/read`, {
      method: 'PATCH', credentials: 'include',
    });
    if (response.ok) setDriverNotifications((current) => current.filter((entry) => entry.id !== notificationId));
  };

  const dismissRestockNotification = (notificationId) => {
    setRestockNotifications((current) => {
      const updated = current.filter((entry) => entry.id !== notificationId);
      try { localStorage.setItem(restockNotificationsKey(user.id), JSON.stringify(updated)); } catch {}
      return updated;
    });
  };

  if (checkingSession) return <div className="state-screen">Checking your session...</div>;
  if (!user) return <AuthPage onAuthenticated={(authenticatedUser) => {
    setUser(authenticatedUser);
    setCurrentPage(authenticatedUser.role === 'admin' ? 'admin' : 'dashboard');
  }} />;

  const previewUser = previewRole ? { ...user, role: previewRole } : user;
  const driver = { ...emptyDriver, ...driverData };
  const sidebarNotifications = driverNotifications.filter((notification) => ['sponsor_suspended', 'order_placed'].includes(notification.type));
  const bannerNotifications = driverNotifications.filter((notification) => !['sponsor_suspended', 'order_placed'].includes(notification.type));
  const dashboardSponsorId = driver.sponsors.some((sponsor) => Number(sponsor.id) === Number(selectedDashboardSponsorId))
    ? selectedDashboardSponsorId
    : driver.sponsors[0]?.id ?? null;

  const handleProfileUpdate = (updatedUser) => {
    setUser(updatedUser);
    if (user.role === 'driver') {
      setDriverData((current) => (current ? {
        ...current,
        name: `${updatedUser.firstName || ''} ${updatedUser.lastName || ''}`.trim(),
      } : current));
    }
  };
  const isAdmin = user.role === 'admin';
  const adminPages = ['admin', 'drivers', 'user-log'];
  const isSponsor = user.role === 'sponsor';
  const sponsorPages = ['sponsor-applications', 'sponsor-drivers', 'sponsor-catalog', 'sponsor-orders'];
  const isPreview = Boolean(previewRole);
  const viewRole = previewRole || user.role;
  const reportOptions = viewRole === 'admin'
    ? [
      { value: 'sales', label: 'Sales Reports' },
      { value: 'sponsor-billing', label: 'Sponsor Invoice' },
      { value: 'audit-log', label: 'Audit Log' },
    ]
    : [
      { value: 'audit-log', label: 'Audit Log' },
      { value: 'sponsor-points', label: 'Driver Point Report' },
    ];
  const activeReport = reportOptions.some((option) => option.value === selectedReport)
    ? selectedReport
    : reportOptions[0].value;
  const visiblePage = isPreview
    ? previewRole === 'sponsor' && currentPage === 'dashboard' ? 'sponsor-applications' : currentPage
    : (!isAdmin && adminPages.includes(currentPage)) || (!isSponsor && sponsorPages.includes(currentPage))
    || (!isAdmin && !isSponsor && currentPage === 'reports')
    ? 'dashboard'
    : currentPage;

  return (
    <div className="app">
      <Navbar
        driverName={`${user.firstName} ${user.lastName}`}
        userRole={viewRole}
        currentPage={visiblePage}
        pendingCount={pendingCount}
        previewRole={previewRole}
        onExitPreview={() => {
          setPreviewRole(null);
          setCurrentPage('admin');
        }}
        onPageChange={setCurrentPage}
        onLogout={() => {
          setUser(null);
          setPreviewRole(null);
          setCurrentPage('dashboard');
        }}
      />

      {user.role === 'driver' && (bannerNotifications.length > 0 || restockNotifications.length > 0) && (
        <section className="driver-notifications" aria-label="Driver notifications" aria-live="polite">
          {bannerNotifications.map((notification) => (
            <div className={notification.type === 'application_approved' ? 'driver-notification' : 'driver-notification driver-notification--warning'} key={`application-${notification.id}`}>
              <p>{notification.type === 'application_approved'
                ? `Your application to ${notification.sponsorName} was approved.`
                : notification.type === 'application_rejected'
                  ? `Your application to ${notification.sponsorName} was rejected.${notification.reason ? ` Reason: ${notification.reason}` : ''}`
                  : `${notification.sponsorName} has ended your sponsor affiliation.`}</p>
              <button type="button" aria-label="Dismiss notification" onClick={() => dismissDriverNotification(notification.id)}>Dismiss</button>
            </div>
          ))}
          {restockNotifications.map((notification) => (
            <div className="driver-notification driver-notification--restock" key={`restock-${notification.id}`}>
              <p>{notification.productTitle} is back in stock at {notification.sponsorName}.</p>
              <button type="button" aria-label="Dismiss restock notification" onClick={() => dismissRestockNotification(notification.id)}>Dismiss</button>
            </div>
          ))}
        </section>
      )}

      {visiblePage === 'admin' ? (
        <AdminHomePage
          user={user}
          onPageChange={setCurrentPage}
          onPreviewRole={(role) => {
            setPreviewRole(role);
            setCurrentPage(role === 'driver' ? 'dashboard' : 'sponsor-applications');
          }}
        />
      ) : visiblePage === 'drivers' ? (
        <AdminDriversPage />
      ) : visiblePage === 'sponsor-applications' ? (
        <SponsorApplicationsPage user={previewUser} onPendingCountChange={handlePendingCountChange} preview={isPreview} />
      ) : visiblePage === 'sponsor-drivers' ? (
        <SponsorDriversPage user={previewUser} />
      ) : visiblePage === 'sponsor-catalog' ? (
        <SponsorCatalogPage user={previewUser} />
      ) : visiblePage === 'sponsor-orders' ? (
        <SponsorOrdersPage />
      ) : visiblePage === 'about' ? (
        <AboutPage />
      ) : visiblePage === 'account' ? (
          <AccountPage user={user} sponsors={driver.sponsors} points={driver.points} roleOverride={previewRole || null} readOnly={isPreview} onProfileUpdate={handleProfileUpdate} />
      ) : visiblePage === 'points' ? (
        <PointManagementPage user={previewUser} sponsors={driver.sponsors} readOnly={isPreview} />
      ) : visiblePage === 'reports' ? (
        <main className="reports-page">
          <header className="reports-page__intro">
            <p className="reports-page__eyebrow">{viewRole === 'admin' ? 'Administration' : 'Insights & reporting'}</p>
            <h1>Reports</h1>
            <p>{viewRole === 'admin'
              ? 'Review sales, sponsor invoices, and audit events across the program.'
              : 'Explore driver activity, understand every balance change, and export a report when you need to share it.'}</p>
          </header>
          <div className="reports-selection">
            <label htmlFor="report-selection">Choose a report</label>
            <select
              id="report-selection"
              value={activeReport}
              onChange={(event) => setSelectedReport(event.target.value)}
            >
              {reportOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
          {activeReport === 'sales' && viewRole === 'admin'
            ? <AdminSalesReportsPage />
            : activeReport === 'sponsor-billing' && viewRole === 'admin'
              ? <SponsorBillingReport />
              : activeReport === 'audit-log'
                ? <AuditLogReport isAdmin={viewRole === 'admin'} />
              : <SponsorReportsPage user={previewUser} />}
        </main>
      ) : visiblePage === 'sponsors' ? (
        <SponsorsPage user={previewUser} readOnly={isPreview} />
      ) : visiblePage === 'catalog' ? (
        <CatalogPage
          sponsors={driver.sponsors}
          userId={user.id}
          onOrderPlaced={(order) => {
            setNotificationRefresh((version) => version + 1);
            setDriverData((current) => (current ? {
            ...current,
            points: Number(current.points) - order.pointCost,
            sponsors: current.sponsors.map((sponsor) => Number(sponsor.id) === Number(order.sponsorId)
              ? { ...sponsor, points: Number(sponsor.points || 0) - order.pointCost }
              : sponsor),
            recentPurchases: [{ id: order.orderId, item: order.productTitle, date: order.createdAt, points: Number(order.pointCost) }, ...current.recentPurchases],
            } : current));
          }}
          onOrderCanceled={(order) => setDriverData((current) => (current ? {
            ...current,
            points: Number(current.points) + order.pointCost,
            sponsors: current.sponsors.map((sponsor) => Number(sponsor.id) === Number(order.sponsorId)
              ? { ...sponsor, points: Number(sponsor.points || 0) + order.pointCost }
              : sponsor),
            recentPurchases: current.recentPurchases.filter((purchase) => purchase.id !== order.orderId),
          } : current))}
        />
      ) : visiblePage === 'application' ? (
        <MyApplicationPage user={previewUser} preview={isPreview} />
      ) : (
        <main className="dashboard">
          {user.role === 'driver' && Number(driver.points) < 0 && (
            <section className="negative-points-notice" role="alert">
              Your point value has dropped below 0 and you are at risk of being dropped by your sponsor
            </section>
          )}
          <div className={isSponsor ? 'dashboard__top dashboard__top--sponsor' : 'dashboard__top'}>
            {isSponsor ? (
              <>
                <SponsorWeeklyPointsChart />
                <SponsorPointsBacklog />
              </>
            ) : (
              <>
                <div className="dashboard__points-column">
                  <PointsCard
                    points={driver.points}
                    sponsors={driver.sponsors}
                    selectedSponsorId={dashboardSponsorId}
                    onSponsorChange={setSelectedDashboardSponsorId}
                  />
                  <SponsorConversionCard
                    userRole={user.role}
                    sponsors={driver.sponsors}
                    selectedSponsorId={dashboardSponsorId}
                    onSponsorChange={setSelectedDashboardSponsorId}
                  />
                  <section className="card points-activity-card">
                    <h2 className="card__title">Recent point updates</h2>
                    {driver.balanceNotifications.length === 0 ? (
                      <p className="points-activity-card__empty">No recent point changes yet.</p>
                    ) : (
                      <ul className="points-activity-card__list">
                        {driver.balanceNotifications.map((entry) => (
                          <li key={entry.id} className="points-activity-card__item">
                            <div>
                              <p className="points-activity-card__label">{entry.label}</p>
                              {entry.sponsorName && <p className="points-activity-card__sponsor">{entry.sponsorName}</p>}
                              <p className="points-activity-card__date">{entry.date}</p>
                            </div>
                            <span className={entry.amount >= 0 ? 'points-activity-card__amount points-activity-card__amount--positive' : 'points-activity-card__amount points-activity-card__amount--negative'}>
                              {entry.amount >= 0 ? '+' : '-'}{Math.abs(entry.amount).toLocaleString()} pts
                            </span>
                            <PointChangeReportForm entry={entry} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>

            <div className="dashboard__profile-column">
              <ProfileCard
                name={isPreview ? `${user.firstName} ${user.lastName}`.trim() : driver.name || '—'}
                dateJoined={isPreview ? user.createdAt || '' : driver.dateJoined || ''}
                sponsorName={isPreview ? user.sponsorId ? 'Linked sponsor account' : '—' : driver.sponsorName || '—'}
                sponsors={isPreview ? [] : driver.sponsors}
                sponsor={isPreview ? null : driver.sponsor}
              />

                  <section className="card balance-notifications-card">
                    <h2 className="card__title">Notifications</h2>

                    {driver.balanceNotifications.length === 0 && sidebarNotifications.length === 0 ? (
                      <p className="balance-notifications-card__empty">Your balance updates will appear here.</p>
                    ) : (
                      <ul className="balance-notifications-card__list">
                        {sidebarNotifications.map((notification) => (
                          <li key={`notice-${notification.id}`} className="balance-notifications-card__item">
                            <div>
                              <p className="balance-notifications-card__label">{notification.type === 'order_placed' ? `Order placed with ${notification.sponsorName}.` : `${notification.sponsorName} suspended your account.`}</p>
                              {notification.reason && <p className="balance-notifications-card__label">{notification.type === 'order_placed' ? notification.reason : `Reason: ${notification.reason}`}</p>}
                              {formatNotificationDate(notification.createdAt) && <p className="balance-notifications-card__date">{formatNotificationDate(notification.createdAt)}</p>}
                            </div>
                            <button type="button" className="balance-notifications-card__dismiss" aria-label={`Dismiss ${notification.type === 'order_placed' ? 'order' : 'suspension'} notification from ${notification.sponsorName}`} onClick={() => dismissDriverNotification(notification.id)}>Dismiss</button>
                          </li>
                        ))}
                        {driver.balanceNotifications.map((entry) => (
                          <li key={entry.id} className="balance-notifications-card__item">
                            <div>
                              <p className="balance-notifications-card__label">{entry.label}</p>
                              {entry.sponsorName && <p className="balance-notifications-card__sponsor">{entry.sponsorName}</p>}
                              <p className="balance-notifications-card__date">{entry.date}</p>
                            </div>
                            <span className={entry.amount >= 0 ? 'balance-notifications-card__amount balance-notifications-card__amount--positive' : 'balance-notifications-card__amount balance-notifications-card__amount--negative'}>
                              {entry.amount >= 0 ? '+' : '-'}{Math.abs(entry.amount).toLocaleString()} pts
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              </>
            )}
          </div>

          {user.role === 'driver' && (
            <section className="dashboard__charts" aria-label="Point history">
              <PointsGainedChart />
              <PointsLostChart />
              <div className="dashboard__charts-wide">
                <PointsTrendChart />
              </div>
            </section>
          )}

          {user.role !== 'sponsor' && <section className="dashboard__panel">
            <div className="dashboard__tabs" aria-label="Dashboard sections">
              <button
                type="button"
                className={activeTab === 'purchases' ? 'dashboard__tab dashboard__tab--active' : 'dashboard__tab'}
                onClick={() => setActiveTab('purchases')}
              >
                Recent Purchases
              </button>
              <button
                type="button"
                className={activeTab === 'saved' ? 'dashboard__tab dashboard__tab--active' : 'dashboard__tab'}
                onClick={() => setActiveTab('saved')}
              >
                Saved Items
              </button>
            </div>

            {isPreview && <p className="dashboard-preview-note">Your administrator details are displayed in the driver portal. No records can be changed in preview.</p>}
            {activeTab === 'purchases' ? (
              <PurchasesTable purchases={driver.recentPurchases} />
            ) : (
              <SavedItemsPanel sponsors={driver.sponsors} userId={user.id} />
            )}
          </section>}
        </main>
      )}
    </div>
  );
}

function AuthPage({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', firstName: '', lastName: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const updateField = (event) => setForm({ ...form, [event.target.name]: event.target.value });

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(isRegistering ? { ...form, role: 'driver' } : form),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Something went wrong.');
      onAuthenticated(data.user);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  const isRegistering = mode === 'register';
  return (
    <main className="auth-page">
      <section className="auth-panel">
        <div className="auth-panel__brand"><span className="navbar__mark" aria-hidden="true" /> Lightning McQueen</div>
        <p className="auth-panel__eyebrow">Driver rewards portal</p>
        <h1>{isRegistering ? 'Create your account.' : 'Welcome back.'}</h1>
        <p className="auth-panel__intro">{isRegistering ? 'Join the team and start earning points.' : 'Sign in to view your points, profile, and purchases.'}</p>

        <form className="auth-form" onSubmit={submit}>
          {isRegistering && <div className="auth-form__row">
            <label>First name<input name="firstName" value={form.firstName} onChange={updateField} autoComplete="given-name" required /></label>
            <label>Last name<input name="lastName" value={form.lastName} onChange={updateField} autoComplete="family-name" required /></label>
          </div>}
          <label>Email address<input type="email" name="email" value={form.email} onChange={updateField} autoComplete="email" required /></label>
          <label>Password
            <span className="auth-form__password-field">
              <input type={showPassword ? 'text' : 'password'} name="password" value={form.password} onChange={updateField} autoComplete={isRegistering ? 'new-password' : 'current-password'} required />
              <button className="auth-form__password-toggle" type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </span>
          </label>
          {error && <p className="auth-form__error" role="alert">{error}</p>}
          <button className="auth-form__submit" type="submit" disabled={loading}>{loading ? 'Please wait...' : isRegistering ? 'Create account' : 'Log in'}</button>
        </form>
        <button className="auth-form__switch" type="button" onClick={() => { setMode(isRegistering ? 'login' : 'register'); setError(''); }}>
          {isRegistering ? 'Already have an account? Log in' : 'No account yet? Register'}
        </button>
      </section>
    </main>
  );
}
