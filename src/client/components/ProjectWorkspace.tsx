import { useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  Annotation,
  AnnotationStreamEvent,
  AnswerLength,
  Conversation,
  HealthStatus,
  Notebook,
  Project,
} from "../../shared/domain";
import { api, streamAnnotationJob } from "../api";
import { useOutline } from "../hooks/useOutline";
import { useWorkspaceNavigation } from "../hooks/useWorkspaceNavigation";
import { scrollToAnnotation } from "../utils/annotation-highlight";
import { BranchTree } from "./BranchTree";
import { ConversationWorkspace, type LiveJob } from "./ConversationWorkspace";
import { NotebookWorkspace } from "./NotebookWorkspace";

export function ProjectWorkspace({ project, onHome }: { project: Project; onHome: () => void }) {
  const [navigationWidth, setNavigationWidth] = useState(() => Number(localStorage.getItem("mindbranch:navigation-width") || 230));
  const resizing = useRef(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [trash, setTrash] = useState<Conversation[]>([]);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const {
    state: { activeNotebookId, newNotebookId, activeMainId, showTrash },
    patch: patchNavigation, selectConversation, selectNotebook, toggleTrash,
  } = useWorkspaceNavigation();
  const { outlines, unread, updateOutline, markOutlineSeen, markConversationUnread } = useOutline();
  const [liveJobs, setLiveJobs] = useState<Record<string, LiveJob>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!resizing.current) return;
      const nextWidth = Math.min(360, Math.max(170, event.clientX));
      setNavigationWidth(nextWidth);
      localStorage.setItem("mindbranch:navigation-width", String(nextWidth));
    };
    const stop = () => {
      resizing.current = false;
      document.body.classList.remove("is-resizing-workspace");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
  }, []);

  const reloadConversations = async () => {
    const [active, trashed] = await Promise.all([api.conversations(project.id), api.trash(project.id)]);
    setConversations(active);
    setTrash(trashed);
    return active;
  };

  useEffect(() => {
    void (async () => {
      try {
        const [status, active, projectNotebooks] = await Promise.all([api.health(), reloadConversations(), api.notebooks(project.id)]);
        setHealth(status);
        setNotebooks(projectNotebooks);
        let list = active;
        if (!list.length) {
          const created = await api.createConversation(project.id);
          list = [created];
          setConversations(list);
        }
        const firstRoot = list.find((item) => !item.parentConversationId) || list[0];
        patchNavigation({ activeMainId: firstRoot.id });
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "应用初始化失败");
      }
    })();
  }, [project.id]);

  const changed = async () => {
    await reloadConversations();
  };

  const processAnnotations = async (annotationIds: string[], answerLength: AnswerLength) => {
    try {
      await streamAnnotationJob(annotationIds, answerLength, (event: AnnotationStreamEvent) => {
        if (event.type === "job_queued") {
          setLiveJobs((current) => ({
            ...current,
            [event.child.id]: {
              jobId: event.job.id,
              childConversationId: event.child.id,
              title: event.child.title,
              text: "",
              status: "queued",
            },
          }));
          markConversationUnread(event.child.id);
          void changed();
        } else if (event.type === "job_started") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "running" } }));
        } else if (event.type === "delta") {
          setLiveJobs((current) => ({ ...current, [event.childConversationId]: { ...current[event.childConversationId], text: (current[event.childConversationId]?.text || "") + event.text } }));
        } else if (event.type === "done") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "completed" } }));
          void changed();
        } else if (event.type === "job_cancelled") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "cancelled" } }));
          void changed();
        } else if (event.type === "job_failed") {
          setError(event.message);
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "failed" } }));
        }
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "批注处理失败");
    }
  };

  const cancelJob = async (job: LiveJob) => {
    setLiveJobs((current) => ({ ...current, [job.childConversationId]: { ...job, status: "cancelling" } }));
    await api.cancelJob(job.jobId);
  };

  const trashConversation = async (id: string) => {
    await api.trashConversation(id);
    const list = await reloadConversations();
    if (id === activeMainId) {
      const root = list.find((item) => !item.parentConversationId);
      patchNavigation({ activeMainId: root?.id || null });
    }
  };

  const restoreConversation = async (id: string) => {
    await api.restoreConversation(id);
    await reloadConversations();
  };

  const createConversation = async () => {
    const created = await api.createConversation(project.id);
    await reloadConversations();
    selectConversation(created.id);
  };

  const createNotebook = async () => {
    const created = await api.createNotebook(project.id);
    setNotebooks(await api.notebooks(project.id));
    selectNotebook(created.id, true);
  };

  const notebookUpdated = (updated: Notebook) => {
    setNotebooks((current) => current.map((item) => item.id === updated.id ? updated : item));
  };

  const refreshNotebookConversations = async () => {
    await reloadConversations();
  };

  const activeMain = conversations.find((item) => item.id === activeMainId) || null;
  const activeNotebook = notebooks.find((item) => item.id === activeNotebookId) || null;
  const chatDisabled = Boolean(health && !health.apiKeyConfigured && !health.mockMode);
  const activeJobList = Object.values(liveJobs).filter((job) => ["queued", "running", "cancelling"].includes(job.status));
  const selectOutline = (conversationId: string, outlineId: string) => {
    selectConversation(conversationId);
    markOutlineSeen(conversationId, outlineId);
    window.setTimeout(() => document.getElementById(outlineId)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };
  const jumpToSource = (annotation: Annotation) => {
    selectConversation(annotation.conversationId);
    window.setTimeout(() => scrollToAnnotation(annotation), 100);
  };

  return (
    <div className="app-shell">
      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}>关闭</button></div>}
      {chatDisabled && <div className="setup-banner">请在 <code>.env</code> 中配置 <code>OPENAI_API_KEY</code>。</div>}

      <div className="workspace" style={{ "--navigation-width": `${navigationWidth}px` } as CSSProperties}>
        <aside className="navigation-panel">
          <button className="sidebar-project-crumb" onClick={onHome}><span>项目</span><strong>{project.name}</strong><i>⌄</i></button>
          <details className="navigation-section" open>
            <summary><span><small>NOTES</small>记事本</span><button onClick={(event) => { event.preventDefault(); void createNotebook(); }}>＋</button></summary>
            <div className="notebook-list">
              {notebooks.map((notebook) => <button className={activeNotebookId === notebook.id ? "active" : ""} key={notebook.id} onClick={() => selectNotebook(notebook.id)}><span>▤</span>{notebook.title}</button>)}
              {!notebooks.length && <p>还没有记事本</p>}
            </div>
          </details>
          <details className="navigation-section" open>
            <summary><span><small>ROOTS</small>根会话</span><button onClick={(event) => { event.preventDefault(); void createConversation(); }}>＋</button></summary>
            <BranchTree
              mode="roots"
              conversations={conversations}
              outlines={outlines}
              unread={unread}
              activeId={activeMainId}
              onSelect={(id) => {
                selectConversation(id);
                markOutlineSeen(id, "__conversation__");
              }}
              onSelectOutline={selectOutline}
              onTrashConversation={trashConversation}
            />
          </details>
          <details className="navigation-section annotation-branch-section">
            <summary><span><small>ANNOTATIONS</small>批注会话分支</span><em>{conversations.filter((item) => item.origin === "annotation").length}</em></summary>
            <BranchTree
              mode="branches"
              conversations={conversations}
              outlines={outlines}
              unread={unread}
              activeId={activeMainId}
              onSelect={(id) => {
                selectConversation(id);
                markOutlineSeen(id, "__conversation__");
              }}
              onSelectOutline={selectOutline}
              onTrashConversation={trashConversation}
            />
          </details>
          <button className="trash-toggle" onClick={toggleTrash}>回收站 <span>{trash.length}</span></button>
          {showTrash && (
            <div className="trash-list">
              {!trash.length && <p>回收站为空</p>}
              {trash.map((item) => <div key={item.id}><span>{item.title}</span><button onClick={() => void restoreConversation(item.id)}>恢复</button></div>)}
            </div>
          )}
        </aside>
        <div
          className="workspace-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize workspace"
          onPointerDown={(event) => {
            event.preventDefault();
            resizing.current = true;
            document.body.classList.add("is-resizing-workspace");
          }}
        />

        <main className="content-stack">
          {activeNotebook ? (
            <NotebookWorkspace
              key={activeNotebook.id}
              notebook={activeNotebook}
              initialMode={activeNotebook.id === newNotebookId ? "edit" : "read"}
              onUpdated={notebookUpdated}
              onConversationsChanged={refreshNotebookConversations}
              onError={setError}
            />
          ) : activeMain ? (
            <div className="main-zone">
              <ConversationWorkspace
                key={activeMain.id}
                conversation={activeMain}
                disabled={chatDisabled}
                externalStream={liveJobs[activeMain.id]}
                onProcess={processAnnotations}
                onChanged={changed}
                onOutlineChange={updateOutline}
                unreadOutlineIds={new Set(unread[activeMain.id] || [])}
                onOutlineSeen={markOutlineSeen}
                onJumpToSource={jumpToSource}
                onError={setError}
              />
            </div>
          ) : null}
        </main>
      </div>

      <div className="job-toasts">
        {activeJobList.map((job) => (
          <div className="job-toast" key={job.jobId}>
            <div><strong>{job.status === "queued" ? "正在请求批注回答" : job.status === "cancelling" ? "正在停止" : "正在生成子回答"}</strong><span>{job.title}</span></div>
            {job.status !== "cancelling" && <button onClick={() => void cancelJob(job)}>停止生成</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
