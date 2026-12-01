import { getDeveloperPage } from '@/lib/developer-api';

export function GET(request: Request) {
  return getDeveloperPage(request, 'inventory');
}
