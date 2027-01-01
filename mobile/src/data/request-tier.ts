import { authPolicy } from './auth-policy.generated';

export function requestTier(method: string, pathname: string) {
  const segments = pathname.split('/');
  return (
    authPolicy.find(
      ([m, template]) =>
        m === method &&
        template.split('/').length === segments.length &&
        template
          .split('/')
          .every(
            (part, index) =>
              part.startsWith('{') || part.toLowerCase() === segments[index]?.toLowerCase(),
          ),
    )?.[2] ?? null
  );
}
