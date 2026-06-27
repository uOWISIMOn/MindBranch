import { useReducer } from "react";

export interface WorkspaceNavigationState {
  activeMainId: string | null;
  activeNotebookId: string | null;
  newNotebookId: string | null;
  showTrash: boolean;
}

type Action =
  | { type: "patch"; value: Partial<WorkspaceNavigationState> }
  | { type: "select-conversation"; id: string | null }
  | { type: "select-notebook"; id: string; isNew: boolean }
  | { type: "toggle-trash" };

export const initialWorkspaceNavigationState: WorkspaceNavigationState = {
  activeMainId: null,
  activeNotebookId: null,
  newNotebookId: null,
  showTrash: false,
};

export function workspaceNavigationReducer(state: WorkspaceNavigationState, action: Action): WorkspaceNavigationState {
  if (action.type === "patch") return { ...state, ...action.value };
  if (action.type === "select-conversation") {
    return { ...state, activeMainId: action.id, activeNotebookId: null, newNotebookId: null };
  }
  if (action.type === "select-notebook") {
    return { ...state, activeNotebookId: action.id, newNotebookId: action.isNew ? action.id : null };
  }
  return { ...state, showTrash: !state.showTrash };
}

export function useWorkspaceNavigation() {
  const [state, dispatch] = useReducer(workspaceNavigationReducer, initialWorkspaceNavigationState);
  return {
    state,
    patch: (value: Partial<WorkspaceNavigationState>) => dispatch({ type: "patch", value }),
    selectConversation: (id: string | null) => dispatch({ type: "select-conversation", id }),
    selectNotebook: (id: string, isNew = false) => dispatch({ type: "select-notebook", id, isNew }),
    toggleTrash: () => dispatch({ type: "toggle-trash" }),
  };
}
