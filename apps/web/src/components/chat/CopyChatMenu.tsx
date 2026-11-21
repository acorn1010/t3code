import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CopyIcon, FileTextIcon, MessagesSquareIcon } from "lucide-react";

import { copyThreadMarkdown } from "../../lib/copyThreadMarkdown";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function CopyChatMenu({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const label = gt("Copy chat as Markdown");
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button type="button" variant="ghost-muted" size="icon-xs" aria-label={label} />
              }
            />
          }
        >
          <CopyIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuItem onClick={() => void copyThreadMarkdown(threadRef, "conversation")}>
          <MessagesSquareIcon />
          <T>Copy conversation</T>
        </MenuItem>
        <MenuItem onClick={() => void copyThreadMarkdown(threadRef, "full")}>
          <FileTextIcon />
          <T>Copy full chat</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
