# WhatsApp setup

The PMS sends WhatsApp messages through Meta's WhatsApp Cloud API. This guide covers the steps that are done in Meta, not in the code.

## 1. Meta account (one time, about 1–3 days of waiting)

1. Go to **business.facebook.com** and create or open the hotel's Business portfolio.
2. Complete **Business verification** (Settings → Business info). You need the GST certificate or another registration document. Without verification, you can message only a few test numbers.
3. Go to **developers.facebook.com → My Apps → Create app**. Choose type **Business**, then add the **WhatsApp** product.
4. In **WhatsApp → API Setup**, add the hotel's phone number and verify it by SMS or call.
   - The number **cannot be in use on the WhatsApp or WhatsApp Business app** at the same time. Use a new SIM, or delete WhatsApp from that number first.
5. Create a **permanent token**. The token on the API Setup page expires in 24 hours.
   1. In Business settings, go to **Users → System users → Add** and give the system user the Admin role.
   2. Click **Add assets**, select the app, and give it Full control.
   3. Click **Generate token**, select the app, and tick the `whatsapp_business_messaging` and `whatsapp_business_management` permissions.
6. Add a payment method in **WhatsApp Manager → Payment settings**. Utility messages cost roughly ₹0.12–0.15 each in India.

## 2. Server `.env`

```
WHATSAPP_PHONE_ID=<Phone number ID from API Setup>
WHATSAPP_ACCESS_TOKEN=<permanent system-user token>
WHATSAPP_BUSINESS_ID=<WhatsApp Business Account ID>
HOTEL_WHATSAPP_NUMBER=91XXXXXXXXXX    # shown to guests; also the fallback for staff alerts
```

Restart the server. Redis is optional: if Redis is running, failed sends are retried 4 times. If not, each message is tried once and can be resent from the PMS.

## 3. In the PMS: WhatsApp page (sidebar → System → WhatsApp)

1. **Settings tab → Send a test**: enter your own mobile number. This uses Meta's ready-made `hello_world` template, so it works before your own templates are approved.
2. For each message type, click the document icon. Copy the suggested text and create that template in **WhatsApp Manager → Message templates**:
   - Category **Utility**, language **English**.
   - Keep the `{{1}}`, `{{2}}`, … placeholders in the same order.
3. Once Meta approves a template (usually within minutes to a day), type its name into that row and click **Save**.
4. Turn on **Send WhatsApp messages automatically**.

Until a message type has an approved template, it goes out as plain text. WhatsApp delivers plain text only to people who messaged the hotel in the last 24 hours. Everyone else gets nothing, and the PMS shows the message as failed with Meta's reason.

## 4. Day to day

- **Messages tab**: every message, with status Queued, Sent or Failed, and the reason for any failure. A failed message has a **Resend** button.
- **Reservations list**: the green WhatsApp icon sends the booking confirmation.
- **Invoice page**: the **Send on WhatsApp** button sends the bill summary.
- Common failure reasons:
  - `(#131030)`: the number isn't on WhatsApp, or isn't on your test list yet.
  - `(#132001)`: the template name or language is wrong.
  - `(#131047)`: more than 24 hours have passed, so the message needs a template.
