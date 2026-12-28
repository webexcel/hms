import { hotelInfo } from '../../data/hotelInfo';

const text = 'Hello, I have a question about Hotel Udhayam International.';
const href = `https://wa.me/${hotelInfo.whatsapp}?text=${encodeURIComponent(text)}`;

/** Floating button on every page. Opens a WhatsApp chat with the hotel. */
export default function WhatsAppButton() {
  return (
    <a className="whatsapp-button" href={href} target="_blank" rel="noopener noreferrer" aria-label="Chat with us on WhatsApp">
      <i className="bi bi-whatsapp" aria-hidden="true"></i>
      <span>Chat with us</span>
    </a>
  );
}
