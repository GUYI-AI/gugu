import type { PlainCustomer, PlainThreadWithCustomer } from '../../../integrations/impl/plain/types';

const PRIORITY_LABELS = ['Urgent', 'High', 'Normal', 'Low'] as const;

export function formatPlainContext(thread: PlainThreadWithCustomer): string | undefined {
  const lines: string[] = [];
  const priority = priorityLabel(thread.priority);
  if (priority) lines.push(`Priority: ${priority}`);

  const customerLine = formatCustomer(thread.customer);
  if (customerLine) lines.push(customerLine);

  const description = thread.description?.trim();
  const preview = thread.previewText?.trim();
  if (description && description !== preview) {
    lines.push('');
    lines.push(description);
  }

  return lines.length ? lines.join('\n') : undefined;
}

function priorityLabel(priority: number | null | undefined): string | undefined {
  if (priority == null) return undefined;
  return PRIORITY_LABELS[priority] ?? `P${priority}`;
}

function formatCustomer(customer: PlainCustomer | null | undefined): string | undefined {
  if (!customer) return undefined;

  const fullName = customer.fullName?.trim();
  const email = customer.identities.find(
    (identity) => identity.__typename === 'EmailCustomerIdentity'
  )?.email;
  if (fullName && email) return `Customer: ${fullName} <${email}>`;
  if (fullName || email) return `Customer: ${fullName ?? email}`;
  return undefined;
}
