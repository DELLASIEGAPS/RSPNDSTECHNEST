export interface OfficeEnvironment {
  context?: {
    host?: string;
    mailbox?: {
      item?: {
        itemId?: string;
      };
    };
  };
  HostType?: {
    Outlook?: string;
  };
}

export function getOfficeEnvironment(): OfficeEnvironment | undefined {
  if (typeof Office === "undefined") return undefined;
  return {
    context: {
      host: String(Office.context.host),
      ...(Office.context.mailbox
        ? {
            mailbox: {
              ...(Office.context.mailbox.item
                ? {
                    item: {
                      ...(Office.context.mailbox.item.itemId
                        ? { itemId: Office.context.mailbox.item.itemId }
                        : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
    },
    HostType: { Outlook: String(Office.HostType.Outlook) },
  };
}

export function isOutlookHost(office = getOfficeEnvironment()): boolean {
  return Boolean(office?.HostType?.Outlook && office.context?.host === office.HostType.Outlook);
}

export function getOpenedEmailReference(office = getOfficeEnvironment()): string | undefined {
  const itemId = office?.context?.mailbox?.item?.itemId;
  return typeof itemId === "string" && itemId.trim().length > 0 ? itemId : undefined;
}
