/** What GitHub put on the callback address. */
export interface CallbackParams {
  state: string;
  code: string;
  installationId: number;
  setupAction: string;
  error: string;
}

export function readCallback(search: string): CallbackParams {
  const q = new URLSearchParams(search);
  const id = Number(q.get("installation_id") ?? "");
  return {
    state: q.get("state") ?? "",
    code: q.get("code") ?? "",
    installationId: Number.isSafeInteger(id) && id > 0 ? id : 0,
    setupAction: q.get("setup_action") ?? "",
    error: q.get("error") ?? "",
  };
}
