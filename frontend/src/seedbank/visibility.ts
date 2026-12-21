import type { ItemVisibility } from "../catalog/types";

export interface VisibilityOption {
  value: ItemVisibility;
  label: string;
  hint: string;
}

export const VISIBILITY_OPTIONS: readonly VisibilityOption[] = [
  {
    value: "link",
    label: "Anyone with the link",
    hint: "Send the link to someone. It is not listed in Seedbank.",
  },
  {
    value: "public",
    label: "Listed in Seedbank",
    hint: "Anyone can find it by browsing or searching Seedbank.",
  },
  { value: "private", label: "Only me", hint: "Saved to your account. Nobody else can open it." },
];
