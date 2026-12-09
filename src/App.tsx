import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Layout } from './components/Layout';
import { LoginScreen } from './components/LoginScreen';
import { PhotoProvider } from './context/PhotoContext';
import { StoreProvider, useStore } from './context/StoreContext';
import { canOpen, homeSection, NAV_ORDER } from './lib/permissions';
import { AuditLogPage } from './pages/AuditLogPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { InventoryPage } from './pages/InventoryPage';
import { MastersPage } from './pages/MastersPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { ReportsPage } from './pages/ReportsPage';
import { SalesBillingPage } from './pages/SalesBillingPage';
import { SettingsPage } from './pages/SettingsPage';
import { SuperAdminPage } from './pages/SuperAdminPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { UrdPage } from './pages/UrdPage';
import { NavSection } from './types/database';

/** Pages have addresses like #/sales so links and bookmarks work; the role decides if the page opens. */
function sectionFromHash(): NavSection | null {
  const key = window.location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return (NAV_ORDER as string[]).includes(key) ? (key as NavSection) : null;
}

const ForbiddenPage: React.FC<{ onHome: () => void }> = ({ onHome }) => (
  <div className="mx-auto mt-16 max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
    <ShieldAlert className="mx-auto h-10 w-10 text-rose-600" />
    <div className="mt-3 font-mono-num text-sm font-semibold text-rose-700">403</div>
    <h2 className="mt-1 font-display text-xl font-bold text-slate-900">Not allowed</h2>
    <p className="mt-2 text-sm text-slate-600">Your role does not have access to this page. Ask your Admin if you need it.</p>
    <button
      type="button"
      onClick={onHome}
      className="mt-5 rounded-lg bg-[#B7801A] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#9C6C12]"
    >
      Go to my home page
    </button>
  </div>
);

const AppShell: React.FC = () => {
  const { currentUser, isSuperAdmin } = useStore();
  const [hashSection, setHashSection] = useState<NavSection | null>(sectionFromHash);
  // Pages opened so far in this login. They stay mounted (only hidden) so a
  // half-filled bill or form is still there when you come back to it.
  const [visited, setVisited] = useState<Set<NavSection>>(() => new Set());
  const userId = currentUser?.id ?? null;
  const [visitedFor, setVisitedFor] = useState<string | null>(userId);
  if (visitedFor !== userId) {
    // A different login on this counter starts with fresh pages: nothing carries over.
    setVisitedFor(userId);
    setVisited(new Set());
  }

  useEffect(() => {
    const onHash = () => setHashSection(sectionFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (isSuperAdmin) return <SuperAdminPage />;
  if (!currentUser) return <LoginScreen />;

  const role = currentUser.role;
  const home = homeSection(role);
  const activeSection = hashSection ?? home;
  const navigate = (section: NavSection) => {
    window.location.hash = `/${section}`;
    setHashSection(section);
  };
  if (canOpen(role, activeSection) && !visited.has(activeSection)) {
    setVisited((v) => new Set(v).add(activeSection));
  }

  const pages: [NavSection, () => React.ReactNode][] = [
    ['dashboard', () => <DashboardPage onNavigate={navigate} />],
    ['sales', () => <SalesBillingPage />],
    ['urd', () => <UrdPage />],
    ['purchases', () => <PurchasesPage />],
    ['inventory', () => <InventoryPage />],
    ['customers', () => <CustomersPage />],
    ['suppliers', () => <SuppliersPage />],
    ['masters', () => <MastersPage />],
    ['reports', () => <ReportsPage />],
    ['audit', () => <AuditLogPage />],
    ['settings', () => <SettingsPage />],
  ];

  return (
    <Layout activeSection={activeSection} onNavigate={navigate}>
      {!canOpen(role, activeSection) && <ForbiddenPage onHome={() => navigate(home)} />}
      {pages.map(([section, render]) =>
        (visited.has(section) || section === activeSection) && canOpen(role, section) ? (
          <div key={section} style={section === activeSection ? undefined : { display: 'none' }}>
            {render()}
          </div>
        ) : null
      )}
    </Layout>
  );
};

export default function App() {
  return (
    <StoreProvider>
      <PhotoProvider>
        <AppShell />
      </PhotoProvider>
    </StoreProvider>
  );
}
