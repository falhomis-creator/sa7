// Search page. T046 (US1) shows results from GET /api/search?q=...
import { useSearchParams } from 'react-router';
import { SearchBox } from '../app/SearchBox';
import { EmptyState } from '../app/states';

export default function Search() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  return (
    <div className="space-y-6">
      <SearchBox autoFocus className="md:max-w-xl" />
      {q ? (
        <EmptyState title={`البحث عن «${q}»`}>النتائج تظهر هنا قريباً.</EmptyState>
      ) : (
        <EmptyState title="ابحث في الاستراحة">اكتب اسم فيلم أو مسلسل، بالعربية أو بالإنجليزية.</EmptyState>
      )}
    </div>
  );
}
