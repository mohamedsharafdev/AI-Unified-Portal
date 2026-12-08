import { Inject, Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';

export interface OutgoingMessage {
  id: string;
  channel: 'email' | 'sms' | 'teams';
  address: string;
  subject: string | null;
  body: string;
}

/** A delivery channel. Register more (Teams, SMS) as providers; none are hard-coded. */
export interface ChannelAdapter {
  readonly channel: OutgoingMessage['channel'];
  send(message: OutgoingMessage): Promise<void>;
}

export const CHANNEL_ADAPTERS = Symbol('CHANNEL_ADAPTERS');

@Injectable()
export class SmtpChannel implements ChannelAdapter {
  readonly channel = 'email' as const;
  private readonly transport: Transporter | null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (!config.SMTP_URL) this.transport = null;
    else if (config.SMTP_URL === 'json:') this.transport = nodemailer.createTransport({ jsonTransport: true });
    else this.transport = nodemailer.createTransport(config.SMTP_URL);
  }

  get enabled(): boolean {
    return this.transport !== null;
  }

  async send(m: OutgoingMessage): Promise<void> {
    if (!this.transport) throw new Error('SMTP is not configured');
    await this.transport.sendMail({ from: this.config.SMTP_FROM, to: m.address, subject: m.subject ?? '', html: m.body });
  }
}
