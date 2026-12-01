import { useEffect } from 'react';
import { Notices, useNotices, type Notice } from '@sempods/app-sdk/react';

/**
 * The SDK's notification host beside the workspace and its filter panel
 * (#429). `AppAccess` keeps its own prompts; the checks publish through
 * `window.workspaceNotices`, as the app's own code would.
 */
export function WorkspaceNotices() {
  const { show } = useNotices();
  useEffect(() => {
    Object.assign(window, {
      workspaceNotices: { show: (notice: Notice) => show(notice) },
    });
  }, [show]);
  return <Notices accessPrompts={false} />;
}
