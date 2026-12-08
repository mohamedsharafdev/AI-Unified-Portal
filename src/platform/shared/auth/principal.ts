/** The authenticated caller, resolved from a verified SSO token. */
export interface Principal {
  tenantId: string;
  userId: string;
  externalId: string;
  companyIds: readonly string[];
  groupIds: readonly string[];
  roles: readonly string[];
}

export const PUBLIC_ROUTE = 'auth:public';
