"use client";

import { useRef } from "react";
import { Check, Send } from "lucide-react";
import { dict } from "@/shared/config";
import {
  useFocusWhenConnected,
  useTelegramConnect,
} from "../model/use-telegram-connect";
import { TelegramConnect } from "./telegram-connect";

interface CheckoutTelegramCardProps {
  /** The guest's order access token from the create call. */
  token: string;
  /** The order number as on the success card, with its «#» («#10045»). */
  orderNumber: string;
  /** Where the confirmation letter went — Telegram is added to it. */
  email: string;
  /** Override the poll cadence (tests). */
  pollIntervalMs?: number;
}

/**
 * «Стежте за замовленням у Telegram» (TASK-679, Checkout.dc.html guest
 * success). The token is bound to THIS order, not to a person: the chat that
 * presses «Старт» gets this order's confirmation summary and its «shipped».
 *
 * Renders nothing until the status read says the bot is available — a card
 * offering a channel the shop cannot deliver would be the silent success plan
 * 187 forbids — and nothing when the read fails (an unknown or claimed token
 * answers 404). The link is issued on click, so the QR appears only after
 * «Підключити Telegram» (owner decision 2, 2026-10-07).
 *
 * Lives in this feature, not in the checkout widget, since TASK-1999: it has
 * two hosts now — the in-place success panel and the guest order page that
 * checkout sends a guest to — and a widget may not import another widget.
 */
export function CheckoutTelegramCard({
  token,
  orderNumber,
  email,
  pollIntervalMs,
}: CheckoutTelegramCardProps) {
  const t = dict.telegramNotifications.guest;
  const connect = useTelegramConnect(
    { kind: "guest", token },
    { pollIntervalMs },
  );
  const { phase } = connect;
  // Waiting → connected unmounts the focused waiting panel; land on the news.
  const connectedRef = useRef<HTMLParagraphElement>(null);
  useFocusWhenConnected(phase, connectedRef);
  if (phase === "loading" || phase === "error" || phase === "na") return null;

  return (
    <section
      aria-labelledby="checkout-telegram-title"
      data-testid="checkout-telegram-card"
      className="flex flex-col gap-3 rounded-card border border-border bg-card p-6 shadow-card"
    >
      <div className="flex items-center gap-3">
        <Send className="size-5 shrink-0 text-primary" aria-hidden />
        <h2
          id="checkout-telegram-title"
          className="font-display text-lg font-bold text-foreground"
        >
          {t.heading}
        </h2>
      </div>

      {phase === "on" ? (
        <p
          ref={connectedRef}
          role="status"
          tabIndex={-1}
          className="flex items-start gap-2 rounded-sm text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          {t.connected(email)}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t.body(orderNumber)}</p>
          <TelegramConnect connect={connect} variant="guest" />
        </>
      )}
    </section>
  );
}
