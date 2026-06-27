import { describe, expect, it } from "vitest";
import { initialWorkspaceNavigationState, workspaceNavigationReducer } from "./useWorkspaceNavigation";

describe("workspaceNavigationReducer", () => {
  it("switches atomically from a notebook to a conversation", () => {
    const notebookState = workspaceNavigationReducer(initialWorkspaceNavigationState, {
      type: "select-notebook", id: "note-1", isNew: true,
    });
    const conversationState = workspaceNavigationReducer(notebookState, {
      type: "select-conversation", id: "conversation-1",
    });
    expect(conversationState).toMatchObject({
      activeMainId: "conversation-1", activeNotebookId: null, newNotebookId: null,
    });
  });
});
