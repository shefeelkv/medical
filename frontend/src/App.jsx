import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import TodayPage from './pages/TodayPage';
import SimpleShopsPage from './pages/SimpleShopsPage';
import SimpleShopScreen from './pages/SimpleShopScreen';
import SimpleStockPage from './pages/SimpleStockPage';
import MorePage from './pages/MorePage';
import ExpensesPage from './pages/ExpensesPage';
import ProfitLossPage from './pages/ProfitLossPage';
import DayClosePage from './pages/DayClosePage';
import DeliveriesPage from './pages/DeliveriesPage';
import ReportsPage from './pages/ReportsPage';
import RoutesPage from './pages/RoutesPage';
import ProductsPage from './pages/ProductsPage';
import SettingsPage from './pages/SettingsPage';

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
  );
}
