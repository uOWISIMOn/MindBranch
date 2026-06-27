import { useState, type FormEvent } from "react";
import type { HomeSettings, Project } from "../../shared/domain";
import type { Theme } from "../App";

export function ProjectHome({
  projects,
  settings,
  theme,
  onCreate,
  onOpen,
  onDelete,
  onUpdateSettings,
  onToggleTheme,
}: {
  projects: Project[];
  settings: HomeSettings;
  theme: Theme;
  onCreate: (name: string) => Promise<void>;
  onOpen: (project: Project) => void;
  onDelete: (project: Project) => Promise<void>;
  onUpdateSettings: (settings: HomeSettings) => Promise<void>;
  onToggleTheme: () => void;
}) {
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [homeTitle, setHomeTitle] = useState(settings.title);
  const [homeDescription, setHomeDescription] = useState(settings.description);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await onCreate(name.trim());
      setName("");
    } finally {
      setCreating(false);
    }
  };

  const openEditor = () => {
    setHomeTitle(settings.title);
    setHomeDescription(settings.description);
    setDeleteTarget(null);
    setEditorOpen(true);
  };

  const saveHome = async () => {
    setSaving(true);
    try {
      await onUpdateSettings({ title: homeTitle.trim(), description: homeDescription.trim() });
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await onDelete(deleteTarget);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return <div className="home-shell">
    <header className="home-header"><a className="brand"><span>MB</span><strong>MindBranch</strong></a></header>
    <main className="project-home">
      <div className="home-intro"><span className="eyebrow">YOUR KNOWLEDGE SPACE</span><h1>{settings.title}</h1><p>{settings.description}</p></div>
      <form className="new-project" onSubmit={submit}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="新项目名称" maxLength={80} />
        <button disabled={!name.trim() || creating}>{creating ? "创建中..." : "创建项目"}</button>
      </form>
      <section className="project-grid">
        {projects.map((project) => <button className="project-card" key={project.id} onClick={() => onOpen(project)}>
          <span className="project-card-icon">Open</span>
          <strong>{project.name}</strong>
          <small>更新于 {new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(project.updatedAt))}</small>
        </button>)}
        {!projects.length && <div className="no-projects">还没有项目，先创建一个吧。</div>}
      </section>
    </main>
    <button className="home-edit-fab" onClick={openEditor} aria-label="编辑主页">Edit</button>
    {editorOpen && <div className="home-editor-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving && !deleting) setEditorOpen(false); }}>
      <section className="home-editor" role="dialog" aria-modal="true" aria-label="编辑主页">
        <div className="home-editor-heading"><span className="eyebrow">HOME SETTINGS</span><h2>编辑主页</h2></div>
        <div className="home-theme-setting">
          <div><strong>主题</strong><span>{theme === "dark" ? "深色模式" : "浅色模式"}</span></div>
          <button type="button" onClick={onToggleTheme}>{theme === "dark" ? "浅色" : "深色"}</button>
        </div>
        <label>主页标题<input value={homeTitle} onChange={(event) => setHomeTitle(event.target.value)} maxLength={160} /></label>
        <label>说明文字<textarea value={homeDescription} onChange={(event) => setHomeDescription(event.target.value)} maxLength={500} rows={3} /></label>
        <div className="home-editor-save"><button disabled={saving || !homeTitle.trim()} onClick={() => void saveHome()}>{saving ? "保存中..." : "保存主页文案"}</button></div>
        <div className="project-management-list">
          <strong>项目管理</strong>
          {projects.map((project) => <div key={project.id}><span>{project.name}</span><button onClick={() => setDeleteTarget(project)}>删除</button></div>)}
          {!projects.length && <p>暂无项目</p>}
        </div>
        {deleteTarget && <div className="delete-project-confirm">
          <p>确认永久删除 “{deleteTarget.name}” 及其全部数据？</p>
          <div><button onClick={() => setDeleteTarget(null)}>取消</button><button className="danger" disabled={deleting} onClick={() => void confirmDelete()}>{deleting ? "删除中..." : "确认删除"}</button></div>
        </div>}
        <button className="home-editor-close" onClick={() => setEditorOpen(false)}>完成</button>
      </section>
    </div>}
  </div>;
}
