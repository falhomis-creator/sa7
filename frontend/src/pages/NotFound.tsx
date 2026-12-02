import { Link, Navigate, useLocation } from 'react-router';
import { EmptyState } from '../app/states';

/** An address of the old library that ran on this server (Default.aspx?..., any .aspx page). */
export const isOldSiteAddress = (pathname: string): boolean => /\.aspx$/i.test(pathname);

export default function NotFound() {
  const { pathname } = useLocation();
  // Subscribers still have the old library in their favourites and in the browser's memory: those
  // addresses open the home page (owner decision 2026-12-02), and the address bar shows "/" after.
  if (isOldSiteAddress(pathname)) return <Navigate to="/" replace />;
  return (
    <EmptyState title="الصفحة غير موجودة">
      <Link to="/" className="text-accent underline underline-offset-4">
        العودة إلى الرئيسية
      </Link>
    </EmptyState>
  );
}
