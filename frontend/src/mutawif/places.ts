import type { Place } from "../domain/headcount";
import { t } from "../i18n";

/** Where a headcount was taken, in the screen's language. */
export function placeLabel(p: Place): string {
  switch (p) {
    case "bus":
      return t("Bus");
    case "hotel":
      return t("Hotel");
    case "airport":
      return t("Airport");
    case "site":
      return t("Holy site");
    case "other":
      return t("Meeting point");
  }
}
