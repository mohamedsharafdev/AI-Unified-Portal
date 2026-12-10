import { Avatar, type AvatarProps } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../api/client';
import { useSession } from '../app/session';

/**
 * Photos from the directory (Entra ID), asked for together: every avatar that mounts in
 * the same moment joins one call. A person without a photo keeps their initials.
 */
const waiting = new Map<string, ((v: string | null) => void)[]>();
let timer: ReturnType<typeof setTimeout> | undefined;

function photoOf(api: ApiClient, id: string): Promise<string | null> {
  return new Promise((resolve) => {
    waiting.set(id, [...(waiting.get(id) ?? []), resolve]);
    timer ??= setTimeout(() => {
      timer = undefined;
      const batch = new Map(waiting);
      waiting.clear();
      const ids = [...batch.keys()];
      for (let i = 0; i < ids.length; i += 50) {
        const part = ids.slice(i, i + 50);
        api
          .get<{ photos: Record<string, string> }>('/people/photos', { ids: part.join(',') })
          .then((r) => part.forEach((x) => batch.get(x)!.forEach((done) => done(r.photos[x] ?? null))))
          .catch(() => part.forEach((x) => batch.get(x)!.forEach((done) => done(null))));
      }
    }, 20);
  });
}

export function PersonAvatar({ userId, name, ...props }: { userId?: string | null; name: string } & Omit<AvatarProps, 'src' | 'name'>) {
  const { api } = useSession();
  const photo = useQuery({
    queryKey: ['people', 'photo', userId],
    queryFn: () => photoOf(api, userId!),
    enabled: !!userId,
    staleTime: 60 * 60_000,
    gcTime: 2 * 60 * 60_000,
  });
  return <Avatar {...props} src={photo.data ?? undefined} name={name} alt={photo.data ? '' : undefined} />;
}
