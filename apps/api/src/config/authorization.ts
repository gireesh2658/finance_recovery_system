export type AuthorizationMode = 'LEGACY' | 'SHADOW' | 'NEW';

export function getAuthorizationMode(): AuthorizationMode {
  const mode = process.env.AUTHORIZATION_MODE;
  
  if (!mode) {
    return 'SHADOW'; // Default safe mode
  }
  
  if (mode === 'LEGACY' || mode === 'SHADOW' || mode === 'NEW') {
    return mode as AuthorizationMode;
  }
  
  // Fail-safe default
  console.warn(`[Config] Invalid AUTHORIZATION_MODE '${mode}', falling back to SHADOW`);
  return 'SHADOW';
}
