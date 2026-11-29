export const harborlineDemoEmail = 'harborline-manager@example.test';
export const harborlineDemoSlug = 'harborline-packaging-test';

export function isHarborlineDemoAccount(email?: string | null) {
  return email?.toLowerCase() === harborlineDemoEmail;
}
