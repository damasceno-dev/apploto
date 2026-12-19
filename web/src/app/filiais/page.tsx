import { requireIdentity } from '@/server/gate/guards';
import { BranchPicker } from '@/components/entry/branch-picker';
export default async function BranchPickerPage({
  searchParams,
}: {
  searchParams: Promise<{ escolher?: string | string[] }>;
}) {
  await requireIdentity();
  return <BranchPicker explicit={(await searchParams).escolher === '1'} />;
}
