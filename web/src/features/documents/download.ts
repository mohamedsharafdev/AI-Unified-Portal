import type { ApiClient } from '../../api/client';

/** Fetches a file from the API and hands it to the browser as a download. */
export async function downloadFile(api: ApiClient, path: string): Promise<void> {
  const { blob, fileName } = await api.file(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** An image from the API as an object URL (the bearer token cannot ride on <img src>). */
export async function imageUrl(api: ApiClient, path: string): Promise<string> {
  const { blob } = await api.file(path);
  return URL.createObjectURL(blob);
}
