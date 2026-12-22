import { useCallback, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type {
  DocumentRecord,
  PermissionRequestItem,
  PermissionRequestRole,
  TreeItemSummary,
  UserProfile
} from "@folio/shared";
import { fetchMyApprovals, fetchTree, fetchUsers, resolvePermissionRequest } from "../api";

interface UseApprovalsOptions {
  activeDocIdRef: MutableRefObject<string | null>;
  activeUserIdRef: MutableRefObject<string>;
  setActiveDoc: Dispatch<SetStateAction<DocumentRecord | null>>;
  setTreeItems: Dispatch<SetStateAction<TreeItemSummary[]>>;
  setUsers: Dispatch<SetStateAction<UserProfile[]>>;
  showToast: (message: string, durationMs?: number) => void;
}

export function useApprovals(options: UseApprovalsOptions) {
  const { activeDocIdRef, activeUserIdRef, setActiveDoc, setTreeItems, setUsers, showToast } =
    options;
  const [pendingApprovals, setPendingApprovals] = useState<PermissionRequestItem[]>([]);

  const refreshPendingApprovals = useCallback(() => {
    void fetchMyApprovals()
      .then(setPendingApprovals)
      .catch((err) => {
        console.warn("[Folio] fetchMyApprovals failed:", err);
      });
  }, []);

  const handleResolveApproval = useCallback(
    async (requestId: string, action: "approve" | "reject", role?: PermissionRequestRole) => {
      const res = await resolvePermissionRequest(requestId, { action, role });
      setPendingApprovals((prev) => prev.filter((item) => item.id !== requestId));
      if (res.meta && activeDocIdRef.current === res.meta.id) {
        setActiveDoc((prev) => (prev ? { ...prev, meta: res.meta! } : prev));
      }
      void fetchTree(activeUserIdRef.current)
        .then(setTreeItems)
        .catch((err) => console.warn("[Folio] refresh tree after approval failed:", err));
      void fetchUsers()
        .then(setUsers)
        .catch((err) => console.warn("[Folio] refresh users after approval failed:", err));
      showToast(action === "approve" ? "已同意权限申请" : "已拒绝权限申请");
    },
    [activeDocIdRef, activeUserIdRef, setActiveDoc, setTreeItems, setUsers, showToast]
  );

  return {
    pendingApprovals,
    setPendingApprovals,
    refreshPendingApprovals,
    handleResolveApproval
  };
}
