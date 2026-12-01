import { Booking, SentEmailRecord, Quotation, CommunicationAuditLog, CommunicationEventType } from '../types';
import { formatCurrency } from './pricingEngine';
import { 
  buildQuoteCommunicationPayload, 
  buildBookingCommunicationPayload, 
  formatProposalEmailFromPayload,
  generateContextualEmailSubject 
} from './communicationDataBuilder';
import {
  buildQuotePresentationModel,
  renderQuoteEmailFromPresentationModel,
  QuotePresentationModel
} from './quotePresentationModel';
import { AppDatabase } from './db';

function base64UrlEncode(str: string): string {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = 20000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export class EmailNotificationService {
  private static instance: EmailNotificationService;

  public static getInstance(): EmailNotificationService {
    if (!EmailNotificationService.instance) {
      EmailNotificationService.instance = new EmailNotificationService();
    }
    return EmailNotificationService.instance;
  }

  public async checkEmailDispatchStatus(idempotencyKey: string): Promise<{
    found: boolean;
    status: string;
    acceptedByProvider: boolean;
    deliveryConfirmed: boolean;
    messageId?: string;
    sentAt?: string;
    provider?: string;
    simulated?: boolean;
    error?: string;
  }> {
    const cleanKey = (idempotencyKey || '').trim();
    if (!cleanKey) {
      return { found: false, status: 'NOT_FOUND', acceptedByProvider: false, deliveryConfirmed: false };
    }
    const baseUrl =
      typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}/api/integrations/gmail/status`
        : 'http://localhost:3000/api/integrations/gmail/status';
    try {
      const res = await fetchWithTimeout(
        `${baseUrl}?idempotencyKey=${encodeURIComponent(cleanKey)}`,
        { method: 'GET' },
        8000
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          found: false,
          status: 'STATUS_CHECK_FAILED',
          acceptedByProvider: false,
          deliveryConfirmed: false,
          error: data.error || `Status check returned HTTP ${res.status}`
        };
      }
      return {
        found: Boolean(data.found),
        status: String(data.status || 'NOT_FOUND'),
        acceptedByProvider: Boolean(data.acceptedByProvider),
        deliveryConfirmed: Boolean(data.deliveryConfirmed),
        messageId: data.messageId,
        sentAt: data.sentAt,
        provider: data.provider,
        simulated: Boolean(data.simulated),
        error: data.error
      };
    } catch (err: any) {
      return {
        found: false,
        status: 'STATUS_CHECK_FAILED',
        acceptedByProvider: false,
        deliveryConfirmed: false,
        error: err?.message || 'Unable to verify prior dispatch status'
      };
    }
  }

  /**
   * Executes live email dispatch via Google Workspace Gmail API v1 endpoint.
   * Mandate: Tracks comprehensive CommunicationAuditLog on every dispatch attempt,
   * never masks configuration or provider failures, and distinguishes provider acceptance from recipient delivery.
   */
  public async sendViaGmailApi(
    to: string, 
    subject: string, 
    htmlBody: string,
    meta?: {
      quoteId?: string;
      bookingId?: string;
      bookingOrderId?: string;
      leadId?: string;
      recipientType?: 'BUYER' | 'B2B_AGENT' | 'DMC_OPS' | 'ADMIN' | 'SUPPLIER';
      eventType?: CommunicationEventType;
      sentBy?: string;
      sentByName?: string;
      idempotencyKey?: string;
      cc?: string[];
      senderName?: string;
      senderEmail?: string;
      attachments?: Array<{
        filename: string;
        mimeType: string;
        contentBase64: string;
      }>;
    },
    textBody?: string
  ): Promise<{
    success: boolean;
    messageId?: string;
    error?: string;
    alreadySent?: boolean;
    acceptedByProvider?: boolean;
    deliveryConfirmed?: boolean;
    provider?: string;
    providerStatus?: string;
  }> {
    const db = AppDatabase.getInstance();
    const communicationId = `comm-email-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const eventType: CommunicationEventType = meta?.eventType || (meta?.quoteId ? 'QUOTE_EMAIL_SENT' : 'BOOKING_EMAIL_SENT');
    const recipientType = meta?.recipientType || (meta?.quoteId ? 'BUYER' : 'DMC_OPS');

    const cleanTo = (to || '').trim();
    if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo) || /^[^\s@]+@example\.com$/i.test(cleanTo)) {
      const invalidErr = !cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)
        ? 'Invalid or missing recipient email address.'
        : `Recipient address "${cleanTo}" uses placeholder domain (@example.com) and cannot be dispatched.`;
      db.saveCommunicationAuditLog({
        id: `audit-${Date.now()}`,
        communicationId,
        quoteId: meta?.quoteId,
        bookingId: meta?.bookingId,
        leadId: meta?.leadId,
        recipientEmail: cleanTo || 'MISSING',
        recipientType,
        channel: 'EMAIL',
        eventType,
        templateVersion: '1.0.0-standard',
        sentAt: new Date().toISOString(),
        sentBy: meta?.sentBy,
        sentByName: meta?.sentByName,
        deliveryStatus: 'FAILED',
        failureReason: invalidErr
      });
      return { success: false, error: invalidErr, acceptedByProvider: false, deliveryConfirmed: false, providerStatus: 'INVALID_RECIPIENT' };
    }

    if (!subject || !subject.trim()) {
      return { success: false, error: 'Email subject line cannot be empty.', acceptedByProvider: false, deliveryConfirmed: false, providerStatus: 'VALIDATION_ERROR' };
    }

    if (!htmlBody || !htmlBody.trim()) {
      return { success: false, error: 'Email HTML body cannot be empty.', acceptedByProvider: false, deliveryConfirmed: false, providerStatus: 'VALIDATION_ERROR' };
    }

    try {
      const storedToken = typeof window !== 'undefined' ? (sessionStorage.getItem('google_access_token') || localStorage.getItem('google_access_token')) : null;
      const idempotencyKey = meta?.idempotencyKey || `${meta?.quoteId || meta?.bookingId || meta?.leadId || cleanTo}-${eventType}-${Date.now()}`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (storedToken && storedToken.trim()) {
        headers['Authorization'] = `Bearer ${storedToken.trim()}`;
      }

      const apiUrl = typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}/api/integrations/gmail/send`
        : 'http://localhost:3000/api/integrations/gmail/send';

      // Dispatch through secure backend integration proxy with bounded timeout
      const res = await fetchWithTimeout(
        apiUrl,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to: cleanTo,
            cc: meta?.cc,
            senderName: meta?.senderName,
            senderEmail: meta?.senderEmail,
            subject,
            htmlBody,
            textBody,
            attachments: meta?.attachments,
            meta: {
              quoteId: meta?.quoteId,
              bookingId: meta?.bookingId,
              bookingOrderId: meta?.bookingOrderId,
              leadId: meta?.leadId,
              recipientType,
              eventType,
              idempotencyKey,
              sentBy: meta?.sentBy,
              sentByName: meta?.sentByName,
              cc: meta?.cc,
              senderName: meta?.senderName,
              senderEmail: meta?.senderEmail
            }
          })
        },
        20000
      );

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        const err = data.error || data.details || `Gmail dispatch failed (${res.status})`;
        db.saveCommunicationAuditLog({
          id: `audit-${Date.now()}`,
          communicationId,
          quoteId: meta?.quoteId,
          bookingId: meta?.bookingId,
          leadId: meta?.leadId,
          recipientEmail: cleanTo,
          recipientType,
          channel: 'EMAIL',
          eventType,
          templateVersion: '1.0.0-standard',
          sentAt: new Date().toISOString(),
          sentBy: meta?.sentBy,
          sentByName: meta?.sentByName,
          deliveryStatus: 'FAILED',
          failureReason: err
        });
        return {
          success: false,
          error: err,
          acceptedByProvider: false,
          deliveryConfirmed: false,
          providerStatus: data.status || 'PROVIDER_REJECTED'
        };
      }

      db.saveCommunicationAuditLog({
        id: `audit-${Date.now()}`,
        communicationId,
        quoteId: meta?.quoteId,
        bookingId: meta?.bookingId,
        leadId: meta?.leadId,
        recipientEmail: cleanTo,
        recipientType,
        channel: 'EMAIL',
        eventType,
        templateVersion: '1.0.0-standard',
        sentAt: data.sentAt || new Date().toISOString(),
        sentBy: meta?.sentBy,
        sentByName: meta?.sentByName,
        deliveryStatus: 'SUCCESS'
      });

      return {
        success: true,
        messageId: data.messageId,
        alreadySent: Boolean(data.alreadySent),
        acceptedByProvider: data.acceptedByProvider !== false,
        deliveryConfirmed: Boolean(data.deliveryConfirmed),
        provider: data.provider || (data.simulated ? 'TRANSACTIONAL_RELAY' : 'GMAIL_API'),
        providerStatus: data.simulated ? 'EMAIL_ACCEPTED_RELAY' : 'EMAIL_SENT_GMAIL_API'
      };
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
      const errorMsg = isAbort
        ? 'Email dispatch timed out waiting for mail gateway response (20s).'
        : (err?.message || 'Network error executing Gmail API');
      db.saveCommunicationAuditLog({
        id: `audit-${Date.now()}`,
        communicationId,
        quoteId: meta?.quoteId,
        bookingId: meta?.bookingId,
        leadId: meta?.leadId,
        recipientEmail: cleanTo,
        recipientType,
        channel: 'EMAIL',
        eventType,
        templateVersion: '1.0.0-standard',
        sentAt: new Date().toISOString(),
        sentBy: meta?.sentBy,
        sentByName: meta?.sentByName,
        deliveryStatus: 'FAILED',
        failureReason: errorMsg
      });
      return {
        success: false,
        error: errorMsg,
        acceptedByProvider: false,
        deliveryConfirmed: false,
        providerStatus: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR'
      };
    }
  }

  /**
   * Generates production emails for a newly submitted booking derived from authoritative communication model
   */
  public generateBookingEmails(booking: Booking): SentEmailRecord[] {
    const sentAt = new Date().toISOString();
    const clientEmail = booking.customer.email || 'traveler@example.com';
    const dmcEmail = 'sales@theunbound.in';
    const payload = buildBookingCommunicationPayload(booking, 'BUYER');

    const clientSubject = generateContextualEmailSubject('NEW_BOOKING', {
      destination: payload.destination,
      bookingRef: payload.bookingReference,
      customerName: payload.customer.name,
      travelDate: payload.travelDates
    });
    
    const dmcSubject = `[URGENT 24-48H SLA] New Ground Booking [${payload.bookingReference}] — ${payload.customer.name} (${payload.destination}) — ${payload.formattedTotalPrice}`;

    const clientHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; color: #0f172a; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <!-- Header -->
        <div style="background-color: #0f172a; padding: 28px 24px; text-align: left; border-bottom: 3px solid #00C6A6;">
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <div>
              <h1 style="margin: 0; font-size: 22px; font-weight: 900; letter-spacing: -0.5px; color: #ffffff; text-transform: uppercase;">Booking Confirmation</h1>
              <p style="margin: 4px 0 0 0; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 2px; color: #00E5C0;">Ground Operations Desk</p>
            </div>
            <div style="text-align: right; background: rgba(255,255,255,0.1); padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.15);">
              <span style="font-size: 10px; text-transform: uppercase; color: #94a3b8; display: block; font-weight: 700;">Booking Reference</span>
              <span style="font-family: monospace; font-size: 14px; font-weight: 700; color: #ffffff;">${payload.bookingReference}</span>
            </div>
          </div>
        </div>

        <!-- 24-48 Hour SLA Prominent Notice Banner -->
        <div style="background-color: #f0fdf4; border-left: 4px solid #008972; padding: 18px 24px; margin: 20px 24px; border-radius: 0 12px 12px 0;">
          <div>
            <p style="margin: 0 0 4px 0; font-size: 14px; font-weight: 800; color: #008972; text-transform: uppercase; letter-spacing: 0.5px;">
              ✓ Booking Request Submitted Successfully
            </p>
            <p style="margin: 0; font-size: 13px; line-height: 1.6; color: #166534; font-weight: 500;">
              Your booking has been received and logged in our ground dispatch queue. Our operations team is verifying hotel all-clear and chauffeur allocations. <strong>Your confirmed travel voucher and status will be updated within 24–48 hours.</strong>
            </p>
          </div>
        </div>

        <!-- Reservation Context -->
        <div style="padding: 0 24px 20px 24px;">
          <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 16px 0;">
            Dear <strong>${payload.customer.name || 'Valued Partner'}</strong>,
          </p>

          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 24px;">
            <h3 style="margin: 0 0 12px 0; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; color: #64748b;">
              Trip & Passenger Summary
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
              <tr>
                <td style="padding: 4px 0; color: #64748b; width: 35%;">Destination:</td>
                <td style="padding: 4px 0; font-weight: 700; color: #0f172a;">${payload.destination}</td>
              </tr>
              <tr>
                <td style="padding: 4px 0; color: #64748b;">Travel Dates:</td>
                <td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${payload.travelDates}</td>
              </tr>
              <tr>
                <td style="padding: 4px 0; color: #64748b;">Lead Traveler:</td>
                <td style="padding: 4px 0; font-weight: 700; color: #0f172a;">${payload.customer.name}</td>
              </tr>
              <tr>
                <td style="padding: 4px 0; color: #64748b;">Total Travelers:</td>
                <td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${payload.travelers.displayText}</td>
              </tr>
              ${payload.customer.agencyName ? `
              <tr>
                <td style="padding: 4px 0; color: #64748b;">Booking Agency:</td>
                <td style="padding: 4px 0; font-weight: 700; color: #008972;">${payload.customer.agencyName} ${payload.customer.agentRef ? `(Ref: ${payload.customer.agentRef})` : ''}</td>
              </tr>` : ''}
            </table>
          </div>

          <!-- Services Breakdown -->
          <h3 style="margin: 0 0 12px 0; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; color: #64748b;">
            Booked Ground Services (${payload.bookedItems.length} Inclusions)
          </h3>
          <div style="border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; margin-bottom: 24px;">
            ${payload.bookedItems.map(item => `
              <div style="padding: 10px 14px; border-bottom: 1px solid #f1f5f9; display: flex; justify-content: space-between; align-items: center; font-size: 12px;">
                <div>
                  <strong style="color: #0f172a;">${item.name}</strong>
                  <div style="font-size: 11px; color: #64748b;">${item.category} • ${item.destination} • ${item.date || 'Scheduled Itinerary'}</div>
                </div>
                <div style="text-align: right;">
                  <span style="display: inline-block; font-size: 10px; font-weight: 700; text-transform: uppercase; color: #047857; background: #ecfdf5; padding: 2px 7px; border-radius: 4px; border: 1px solid #a7f3d0;">Confirmed</span>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Total Investment -->
          <div style="background-color: #0f172a; border-radius: 12px; padding: 18px 20px; color: #ffffff; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: center;">
            <div>
              <span style="font-size: 11px; text-transform: uppercase; color: #00E5C0; font-weight: 800; letter-spacing: 0.05em; display: block;">TOTAL PACKAGE INVESTMENT</span>
              <span style="font-size: 13px; font-weight: 700; color: #ffffff;">Final Total: ${payload.formattedTotalPrice}</span>
              <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Payment Status: <strong>${payload.paymentStatus}</strong></div>
            </div>
            <div style="text-align: right;">
              <span style="font-size: 22px; font-weight: 900; color: #00E5C0; font-family: monospace;">${payload.formattedTotalPrice}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    const dmcHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; color: #0f172a;">
        <div style="background-color: #0f172a; padding: 24px; border-bottom: 3px solid #e11d48;">
          <h1 style="margin: 0; font-size: 20px; color: #ffffff; font-weight: 800;">Operations Dispatch Queue</h1>
          <p style="margin: 4px 0 0 0; font-size: 12px; color: #fda4af; text-transform: uppercase; font-weight: 700;">Action Required: Supplier Allotment & Chauffeur Assignment</p>
        </div>
        <div style="padding: 24px;">
          <p style="font-size: 14px;"><strong>Booking Reference:</strong> ${payload.bookingReference}</p>
          <p style="font-size: 14px;"><strong>Client Name:</strong> ${payload.customer.name}</p>
          <p style="font-size: 14px;"><strong>Destination:</strong> ${payload.destination}</p>
          <p style="font-size: 14px;"><strong>Total Value:</strong> ${payload.formattedTotalPrice}</p>
          <p style="font-size: 14px;"><strong>SLA Target:</strong> 24–48 Hours to issue confirmed service voucher.</p>
        </div>
      </div>
    `;

    return [
      {
        recipient: clientEmail,
        recipientType: 'CLIENT_AGENT',
        subject: clientSubject,
        bodySnippet: `Thank you for your booking. Your booking reference is ${payload.bookingReference}. Your status will be updated in 24-48 Hrs.`,
        fullHtml: clientHtml,
        sentAt,
        status: 'DELIVERED'
      },
      {
        recipient: dmcEmail,
        recipientType: 'DMC_OPS',
        subject: dmcSubject,
        bodySnippet: `New booking submitted by ${payload.customer.name} (${payload.bookingReference}). Total: ${payload.formattedTotalPrice}. 24-48h SLA active.`,
        fullHtml: dmcHtml,
        sentAt,
        status: 'DELIVERED'
      }
    ];
  }

  /**
   * Builds the canonical QuotePresentationModel and complete email representation
   * (shared single source of truth with Quote Preview, PDF, and WhatsApp).
   */
  public buildCanonicalQuotationEmail(
    quote: Quotation,
    agentInfo?: {
      name?: string;
      agencyName?: string;
      email?: string;
      phone?: string;
      logoUrl?: string;
      address?: string;
      website?: string;
      primaryColor?: string;
      accentColor?: string;
      tagline?: string;
      footerText?: string;
      disclaimer?: string;
      brandingMode?: 'STANDARD' | 'WHITE_LABEL';
      selectedOptionIndexOrId?: number | string;
      customNote?: string;
      formattingMode?: 'PROPOSAL_VIEW' | 'PLAIN_TEXT';
    }
  ): {
    model: QuotePresentationModel;
    subject: string;
    htmlBody: string;
    textBody: string;
    proposalViewHtml: string;
    simpleSemanticHtml: string;
  } {
    const model = buildQuotePresentationModel(quote, {
      name: agentInfo?.name,
      agencyName: agentInfo?.agencyName,
      email: agentInfo?.email,
      phone: agentInfo?.phone,
      logoUrl: agentInfo?.logoUrl,
      address: agentInfo?.address,
      website: agentInfo?.website,
      primaryColor: agentInfo?.primaryColor,
      accentColor: agentInfo?.accentColor,
      tagline: agentInfo?.tagline,
      footerText: agentInfo?.footerText,
      disclaimer: agentInfo?.disclaimer,
      brandingMode: agentInfo?.brandingMode || quote.brandingMode,
      selectedOptionIndexOrId: agentInfo?.selectedOptionIndexOrId
    });

    const { subject, htmlBody, textBody, proposalViewHtml, simpleSemanticHtml } = renderQuoteEmailFromPresentationModel(
      model,
      agentInfo?.customNote,
      agentInfo?.formattingMode || 'PROPOSAL_VIEW'
    );

    return { model, subject, htmlBody, textBody, proposalViewHtml, simpleSemanticHtml };
  }

  /**
   * Generates client-facing quotation proposal email using the canonical QuotePresentationModel.
   * Contains 100% of the quotation details present in Quote Preview & PDF.
   */
  public generateQuotationProposalEmail(
    quote: Quotation, 
    agentInfo?: {
      name?: string;
      agencyName?: string;
      email?: string;
      phone?: string;
      logoUrl?: string;
      address?: string;
      website?: string;
      primaryColor?: string;
      accentColor?: string;
      tagline?: string;
      footerText?: string;
      disclaimer?: string;
      brandingMode?: 'STANDARD' | 'WHITE_LABEL';
      selectedOptionIndexOrId?: number | string;
      customNote?: string;
      formattingMode?: 'PROPOSAL_VIEW' | 'PLAIN_TEXT';
    }
  ): SentEmailRecord & {
    fullText?: string;
    presentationModel?: QuotePresentationModel;
    proposalViewHtml?: string;
    simpleSemanticHtml?: string;
  } {
    const sentAt = new Date().toISOString();
    const recipient = quote.clientEmail || 'client@example.com';

    const { model, subject, htmlBody, textBody, proposalViewHtml, simpleSemanticHtml } = this.buildCanonicalQuotationEmail(quote, agentInfo);

    return {
      recipient,
      recipientType: 'CLIENT_AGENT',
      subject,
      bodySnippet: textBody,
      fullHtml: htmlBody,
      fullText: textBody,
      presentationModel: model,
      proposalViewHtml,
      simpleSemanticHtml,
      sentAt,
      status: 'DELIVERED'
    };
  }
}
