import { associationResponse } from '@/config/app-links';

export const dynamic = 'force-dynamic';

export function GET() {
  return associationResponse('android');
}
