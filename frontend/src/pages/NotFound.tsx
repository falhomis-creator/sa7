import { Link } from 'react-router';
import { EmptyState } from '../app/states';

export default function NotFound() {
  return (
    <EmptyState title="الصفحة غير موجودة">
      <Link to="/" className="text-accent underline underline-offset-4">
        العودة إلى الرئيسية
      </Link>
    </EmptyState>
  );
}
