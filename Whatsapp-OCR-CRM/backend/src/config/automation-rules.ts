export const AUTOMATION_RULE_TYPES = [
  "inquiry_followup",
  "price_drop_alert",
  "repeat_engagement",
  "enquiry_reminder",
  "closed_review",
] as const;

export type AutomationRuleType = (typeof AUTOMATION_RULE_TYPES)[number];

export const OPEN_PIPELINE_STAGES = ["Lead", "Contacted", "Proposal", "Negotiation"] as const;

export const MSG91_TEMPLATE_DOCS = {
  inquiry_followup: {
    variables: ["customer_name", "quote_ref", "company_name"],
    sample: "Hi {{1}}, following up on quote {{2}} from {{3}}. Reply if you'd like to proceed.",
  },
  price_drop: {
    variables: ["customer_name", "product_name", "old_rate", "new_rate", "company_name"],
    sample: "Hi {{1}}, {{2}} dropped from ₹{{3}} to ₹{{4}} from {{5}}.",
  },
  repeat_engagement: {
    variables: ["customer_name", "company_name"],
    sample: "Hi {{1}}, this is {{2}}. Need supplies? Reply with your list for a quick quote.",
  },
  enquiry_reminder: {
    variables: ["customer_name", "quote_ref", "company_name"],
    sample: "Hi {{1}}, following up on quote {{2}} from {{3}}.",
  },
  gallery_catalog: {
    variables: ["customer_name", "gallery_name", "company_name"],
    sample:
      "Hi {{1}}, Please find our {{2}} catalog attached from {{3}}. If you have any questions or would like a quotation, reply to this message. Call Us",
  },
  image_gallery: {
    variables: ["customer_name", "gallery_name", "company_name"],
    sample:
      "Hi {{1}}, Please find our {{2}} catalog attached from {{3}}. Header: document PDF. Namespace: null.",
  },
  google_review: {
    variables: ["customer_name", "company_name"],
    sample: "Hi {{1}}, thank you for your order with {{2}}. Please leave us a Google review (button in message).",
  },
} as const;

export interface RuleDefinition {
  triggerType: AutomationRuleType;
  name: string;
  triggerParams: Record<string, unknown>;
  actionType: string;
  actionParams: Record<string, unknown>;
  isActive: boolean;
  description: string;
}

export const DEFAULT_AUTOMATION_RULES: RuleDefinition[] = [
  {
    triggerType: "inquiry_followup",
    name: "Inquiry Follow-up",
    description: "Send a WhatsApp nudge N days after a quotation is sent with no customer reply.",
    triggerParams: { days: 3 },
    actionType: "send_template",
    actionParams: { templateName: "inquiry_followup" },
    isActive: true,
  },
  {
    triggerType: "price_drop_alert",
    name: "Price Drop Alert",
    description:
      "Notify per enquiry in Negotiation that includes a product when its rate drops (within the enquiry age window). Not tied to customer CRM stage.",
    triggerParams: { threshold: 0, maxInquiryAgeDays: 30 },
    actionType: "send_template",
    actionParams: { templateName: "price_drop" },
    isActive: true,
  },
  {
    triggerType: "repeat_engagement",
    name: "Repeat Engagement",
    description:
      "Daily message to customers in open pipeline stages whose last enquiry is older than the inactive period.",
    triggerParams: {
      inactiveDays: 30,
      scheduleTime: "09:00",
      stages: [...OPEN_PIPELINE_STAGES],
    },
    actionType: "send_template",
    actionParams: { templateName: "repeat_engagement" },
    isActive: true,
  },
  {
    triggerType: "enquiry_reminder",
    name: "Last Inquiry Reminder",
    description:
      "Daily reminder for customers (not Closed) about their last sent quotation with no reply.",
    triggerParams: { daysSinceSent: 7, scheduleTime: "09:00" },
    actionType: "send_template",
    actionParams: { templateName: "enquiry_reminder" },
    isActive: true,
  },
  {
    triggerType: "closed_review",
    name: "Google Review Request",
    description:
      "When an enquiry is moved to Won, send a WhatsApp message asking the customer to leave a Google review.",
    triggerParams: {},
    actionType: "send_template",
    actionParams: { templateName: "google_review" },
    isActive: true,
  },
];

export const CRON_RULE_TYPES: AutomationRuleType[] = ["repeat_engagement", "enquiry_reminder"];

export function isCronRuleType(type: string): type is AutomationRuleType {
  return CRON_RULE_TYPES.includes(type as AutomationRuleType);
}

/** Map legacy trigger types still present in DB or queued jobs. */
export const LEGACY_TRIGGER_TYPE_ALIASES: Record<string, AutomationRuleType> = {
  inactivity_followup: "inquiry_followup",
};

export function normalizeTriggerType(triggerType: string): string {
  return LEGACY_TRIGGER_TYPE_ALIASES[triggerType] || triggerType;
}
