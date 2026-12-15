import React from "react";
import { BrowsePassModal } from "./BrowsePassModal";

export { normalizeToLocalUri, uriToOsPath } from "../utils/browseUtils";

interface FolderPickerModalProps {
  title?: string;
  initialUri?: string;
  returnFormat?: "uri" | "path";
  multiple?: boolean;
  allowFiles?: boolean;
  onSelect: (value: string) => void;
  onSelectMultiple?: (values: string[]) => void;
  onClose: () => void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  title,
  initialUri,
  returnFormat = "uri",
  multiple = false,
  allowFiles = false,
  onSelect,
  onSelectMultiple,
  onClose,
}) => (
  <BrowsePassModal
    title={title}
    initialUri={initialUri}
    returnFormat={returnFormat}
    multiple={multiple}
    mode={allowFiles ? "both" : "folder"}
    onSelect={onSelect}
    onSelectMultiple={onSelectMultiple}
    onClose={onClose}
  />
);
