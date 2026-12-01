// Pages whose user story comes later show what they will hold.
import { EmptyState } from '../app/states';

export function Placeholder({ title, text }: { title: string; text: string }) {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">{title}</h1>
      <EmptyState title="قريباً">{text}</EmptyState>
    </div>
  );
}
