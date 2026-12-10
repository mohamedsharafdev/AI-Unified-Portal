import { useEffect, useState } from 'react';
import { useSession } from '../../app/session';
import { imageUrl } from './download';

/** An API image (signature, stamp) as an object URL; refetched when key changes, null when there is none. */
export function useApiImage(path: string | null, key: string | undefined): string | null {
  const { api } = useSession();
  const want = path && key ? `${path}#${key}` : null;
  const [got, setGot] = useState<{ for: string; url: string } | null>(null);
  useEffect(() => {
    if (!want || !path) return;
    let alive = true;
    let made: string | null = null;
    imageUrl(api, path)
      .then((u) => {
        made = u;
        if (alive) setGot({ for: want, url: u });
        else URL.revokeObjectURL(u);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [api, path, want]);
  return got && got.for === want ? got.url : null;
}
