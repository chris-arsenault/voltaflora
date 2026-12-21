import { useCallback, type MouseEvent, type ReactNode } from "react";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import { openItemInStudio } from "./seedbankBridge";

export interface UseStudioLinkProps {
  slug: string;
  part?: string;
  targetKind?: string;
  className: string;
  children: ReactNode;
}

export function UseStudioLink({ slug, part, targetKind, className, children }: UseStudioLinkProps) {
  const href = buildUseInVoltafloraUrl(slug, { part, targetKind });

  const handleClick = useCallback(
    (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      void openItemInStudio({ slug, part, targetKind });
    },
    [part, slug, targetKind]
  );

  return (
    <a className={className} href={href} onClick={handleClick}>
      {children}
    </a>
  );
}
