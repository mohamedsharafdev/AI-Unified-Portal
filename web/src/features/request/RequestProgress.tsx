import { Card, Stepper } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconCheck, IconX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { ApprovalView } from '../../api/types';
import classes from './RequestPage.module.css';

/**
 * Where the request is, at a glance: submitted, each approval stage, closed.
 * Horizontal from tablets up, vertical on phones. The timeline below keeps the detail.
 */
export function RequestProgress({ submitted, closed, approval }: { submitted: boolean; closed: boolean; approval: ApprovalView | undefined }) {
  const { t } = useTranslation();
  const wide = useMediaQuery('(min-width: 48em)', true);
  const latestRound = Math.max(1, ...(approval?.steps.map((s) => s.round) ?? [1]));
  const stages = (approval?.instance.stages ?? []).map((stage) => {
    const step = [...(approval?.steps ?? [])].reverse().find((s) => s.stage_key === stage.key && s.round === latestRound);
    return { key: stage.key, name: stage.name, state: step?.state ?? 'pending' };
  });

  const steps = [
    { key: 'submitted', label: t('request.progressSubmitted'), state: submitted ? 'approved' : 'pending' },
    ...stages.map((s) => ({ key: s.key, label: s.name, state: s.state })),
    { key: 'closed', label: t('request.progressClosed'), state: closed ? 'approved' : 'pending' },
  ];
  const firstOpen = steps.findIndex((s) => s.state !== 'approved' && s.state !== 'rejected' && s.state !== 'cancelled');
  const active = firstOpen === -1 ? steps.length : firstOpen;
  const rejected = steps.some((s) => s.state === 'rejected');

  return (
    <Card className={classes.panel} mb="lg" aria-label={t('request.progress')} component="section">
      <Stepper
        active={active}
        orientation={wide ? 'horizontal' : 'vertical'}
        size="sm"
        iconSize={32}
        color="lagoon"
        allowNextStepsSelect={false}
        completedIcon={<IconCheck size={16} />}
      >
        {steps.map((s) => (
          <Stepper.Step
            key={s.key}
            label={<bdi>{s.label}</bdi>}
            color={s.state === 'rejected' || (rejected && s.key === 'closed') ? 'red' : undefined}
            completedIcon={s.state === 'rejected' ? <IconX size={16} /> : undefined}
            loading={false}
          />
        ))}
      </Stepper>
    </Card>
  );
}
