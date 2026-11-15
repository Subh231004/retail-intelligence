import { AsyncLocalStorage } from "async_hooks";

export interface TenantContextStore {
  tenantId: string;
}

export const tenantContext = new AsyncLocalStorage<TenantContextStore>();

export function getTenantId(): string | undefined {
  return tenantContext.getStore()?.tenantId;
}

export function requireTenantId(): string {
  const id = getTenantId();
  if (!id) {
    throw new Error("Tenant context is not set");
  }
  return id;
}

export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return tenantContext.run({ tenantId }, fn);
}

export async function runWithTenantAsync<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId }, fn);
}
