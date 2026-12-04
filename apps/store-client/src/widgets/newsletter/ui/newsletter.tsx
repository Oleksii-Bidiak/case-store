"use client";

import { Send, Camera, MessageCircle } from "lucide-react";
import { NewsletterSubscribeForm } from "@/features";
import { dict, PAGE_CONTAINER, H2_CLASS } from "@/shared/config";
import type { SiteContactSettingsEntity } from "@/shared/api/generated/models";

/** The shop's social channels, as «Контакти магазину» stores them. */
export type NewsletterContact = Pick<
  SiteContactSettingsEntity,
  "telegramLink" | "instagramLink" | "viberLink"
>;

// The channels «Контакти магазину» (TASK-345) has fields for — the same three,
// icons and names the footer uses. lucide dropped brand marks, so the icons are
// neutral stand-ins.
const SOCIAL_CHANNELS = [
  { key: "telegramLink", icon: Send, label: "Telegram" },
  { key: "instagramLink", icon: Camera, label: "Instagram" },
  { key: "viberLink", icon: MessageCircle, label: "Viber" },
] as const;

const SOCIAL_ITEM_CLASS =
  "inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold text-foreground transition-all hover:-translate-y-0.5 hover:border-primary hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// Neutral outline, merged over the form's filled default through `cn()`.
const NEWSLETTER_SUBMIT_CLASS =
  "border border-border bg-background text-foreground hover:bg-muted hover:text-primary";

interface NewsletterProps {
  /**
   * The shop's contact settings, fetched by the home page. A channel without a
   * link is left out; with none, the social row is not rendered at all.
   */
  contact?: NewsletterContact | null;
}

/**
 * Newsletter — the homepage subscribe block with the shop's social channels
 * next to the subscribe form. It promises news and sales, never a promo code:
 * subscribing issues none (TASK-2698). Shown only while its NEWSLETTER block is
 * published — the same switch hides the /promo form.
 *
 * TASK-741: the channels used to be four dictionary placeholders (`href: "#"`)
 * that answered a click with a «незабаром» toast, while the owner's real links
 * sat in «Контакти магазину» unused. They now come from there, and a channel
 * the owner has not filled in simply is not shown.
 */
export function Newsletter({ contact }: NewsletterProps = {}) {
  const { heading, subtitle } = dict.home.newsletter;
  const channels = SOCIAL_CHANNELS.flatMap((channel) => {
    const href = contact?.[channel.key];
    return href ? [{ ...channel, href }] : [];
  });

  return (
    <section className={PAGE_CONTAINER}>
      <div className="flex flex-wrap items-center justify-between gap-8 rounded-2xl border border-border bg-card p-8 shadow-card sm:p-10">
        <div className="max-w-xl">
          <h2 className={`${H2_CLASS} text-foreground`}>{heading}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p>
          {/* Outline submit (TASK-865): the hero slide CTA is the homepage's
              one primary action (design-system §1). */}
          <NewsletterSubscribeForm
            source="home"
            className="mt-5 max-w-md"
            buttonClassName={NEWSLETTER_SUBMIT_CLASS}
          />
        </div>
        {channels.length > 0 && (
          <ul className="flex flex-wrap items-center gap-2.5">
            {channels.map(({ key, href, icon: Icon, label }) => (
              <li key={key}>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={SOCIAL_ITEM_CLASS}
                >
                  <Icon className="size-5" aria-hidden="true" />
                  {label}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
