export const API_BASE = "https://api.limoapp.com.br/v1";
export const APP_URL  = "https://app.limoapp.com.br";

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: any) { super(message); }
}

async function getStoredTokens(): Promise<{ accessToken: string | null; refreshToken: string | null }> {
  const r = await chrome.storage.local.get(["accessToken", "refreshToken"]);
  return { accessToken: r.accessToken ?? null, refreshToken: r.refreshToken ?? null };
}

export async function tryRefresh(): Promise<string | null> {
  const { refreshToken } = await getStoredTokens();
  if (!refreshToken) return null;
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) return null;
    const { tokens } = await res.json();
    await chrome.storage.local.set({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
    return tokens.accessToken as string;
  } catch {
    return null;
  }
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const { accessToken } = await getStoredTokens();
  const doRequest = (token: string | null) =>
    fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });

  let res = await doRequest(accessToken);
  if (res.status === 401) {
    const fresh = await tryRefresh();
    if (fresh) res = await doRequest(fresh);
    else {
      // Sessão acabou de vez: volta para a tela de login.
      await chrome.storage.local.remove(["accessToken", "refreshToken", "user"]);
    }
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((body as any)?.message ?? `Erro ${res.status}`, res.status, body);
  return body as T;
}

export function openInLimo(path: string) {
  chrome.tabs.create({ url: `${APP_URL}${path}` });
}

// ─── Tipos que a API devolve ─────────────────────────────────────────────────

export interface Company {
  id: string;
  cnpj: string | null;
  legal_name: string;
  trade_name: string | null;
  state: string | null;
  city: string | null;
  sector: string | null;
  domain: string | null;
  website: string | null;
  public_phone: string | null;
  public_email: string | null;
  employee_count_range: string | null;
  revenue_range: string | null;
}

export interface CompanyProfile extends Company {
  main_cnae: string | null;
  registration_status: string | null;
  company_size: string | null;
  capital_social: number | null;
  opening_date: string | null;
  socios: { name: string; cargo: string }[];
}

export interface Person {
  name: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  area: string;
  seniority: string;
  linkedinUrl: string | null;
}

export interface PeopleResult {
  domain: string | null;
  website: string | null;
  linkedinCompany: string | null;
  people: Person[];
  searched: boolean;
}

export interface Technology { name: string; category: string }

export interface SiteInspection {
  domain: string;
  reachable: boolean;
  siteName: string | null;
  title: string | null;
  description: string | null;
  cnpjs: string[];
  emails: string[];
  phones: string[];
  technologies: Technology[];
}

export interface ListSummary { id: string; name: string; contactCount?: number; companyCount?: number }

export const getLists = () => apiFetch<{ lists: ListSummary[] }>("/lists").then((r) => r.lists ?? []);

export async function ensureList(listId: string, newName: string): Promise<string> {
  if (listId !== "__new__") return listId;
  const r = await apiFetch<{ list: { id: string } }>("/lists", { method: "POST", body: JSON.stringify({ name: newName.trim() }) });
  return r.list.id;
}

// Cria o contato (ou acha o que já existe) e, se veio lista, põe nela.
export async function saveContact(data: Record<string, unknown>, listId?: string): Promise<"saved" | "exists"> {
  let id: string;
  let status: "saved" | "exists" = "saved";
  try {
    const r = await apiFetch<{ contact: { id: string } }>("/contacts", { method: "POST", body: JSON.stringify(data) });
    id = r.contact.id;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.body?.contactId) { id = e.body.contactId; status = "exists"; }
    else throw e;
  }
  if (listId) await apiFetch(`/lists/${listId}/contacts`, { method: "POST", body: JSON.stringify({ contactIds: [id] }) });
  return status;
}

export async function saveCompanyToList(c: Company, listId: string): Promise<{ added: number }> {
  return apiFetch("/discovery/save-to-list", {
    method: "POST",
    body: JSON.stringify({
      listId,
      companies: [{
        id: c.id, cnpj: c.cnpj, legal_name: c.legal_name, trade_name: c.trade_name,
        state: c.state, city: c.city, domain: c.domain, sector: c.sector,
        public_email: c.public_email, public_phone: c.public_phone,
      }],
    }),
  });
}
