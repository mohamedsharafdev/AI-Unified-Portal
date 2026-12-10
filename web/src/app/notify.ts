import { notifications } from '@mantine/notifications';
import i18n from '../i18n/i18n';

/** Toast with an accessible, translated close button. The only way screens show notifications. */
export function notify(message: string, color?: string): void {
  notifications.show({
    message,
    color,
    closeButtonProps: { 'aria-label': i18n.t('app.close') },
  });
}
