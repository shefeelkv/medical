import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import TodayPage from './pages/TodayPage';

const SimpleShopsPage = lazy(() => import('./pages/SimpleShopsPage'));
const SimpleShopScreen = lazy(() => import('./pages/SimpleShopScreen'));
const SimpleStockPage = lazy(() => import('./pages/SimpleStockPage'));
const MorePage = lazy(() => import('./pages/MorePage'));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage'));
const ProfitLossPage = lazy(() => import('./pages/ProfitLossPage'));
const DayClosePage = lazy(() => import('./pages/DayClosePage'));
const DeliveriesPage = lazy(() => import('./pages/DeliveriesPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const RoutesPage = lazy(() => import('./pages/RoutesPage'));
const ProductsPage = lazy(() => import('./pages/ProductsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

function RouteFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-400">
      Loading...
    </div>
  );
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading...
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

export default function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Layout />
            </ProtectedRoute>
          }
        >
          <Route index element={<TodayPage />} />
          <Route path="shops" element={<SimpleShopsPage />} />
          <Route path="shops/:id" element={<SimpleShopScreen />} />
          <Route path="stock" element={<SimpleStockPage />} />
          <Route path="more" element={<MorePage />} />
          <Route path="expenses" element={<ExpensesPage />} />
          <Route path="pnl" element={<ProfitLossPage />} />
          <Route path="day-close" element={<DayClosePage />} />
          <Route path="deliveries" element={<DeliveriesPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="routes" element={<RoutesPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
