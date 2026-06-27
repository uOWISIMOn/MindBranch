import { useEffect, useState } from "react";
import type { HomeSettings, Project } from "../shared/domain";
import { api } from "./api";
import { ProjectHome } from "./components/ProjectHome";
import { ProjectWorkspace } from "./components/ProjectWorkspace";

export type Theme = "light" | "dark";

const getInitialTheme = (): Theme => {
  const stored = window.localStorage.getItem("mindbranch-theme");
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [homeSettings, setHomeSettings] = useState<HomeSettings>({
    title: "选择一个项目，开始思考",
    description: "每个项目都有自己的对话、分支和 Markdown 笔记。",
  });
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useEffect(() => {
    void Promise.all([api.projects(), api.homeSettings()])
      .then(([projectList, settings]) => { setProjects(projectList); setHomeSettings(settings); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : "无法加载主页"));
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("mindbranch-theme", theme);
  }, [theme]);

  const createProject = async (name: string) => {
    const created = await api.createProject(name);
    setProjects(await api.projects());
    setActiveProject(created);
  };

  const deleteProject = async (project: Project) => {
    await api.deleteProject(project.id);
    setProjects(await api.projects());
  };

  const updateHomeSettings = async (settings: HomeSettings) => {
    setHomeSettings(await api.updateHomeSettings(settings));
  };


  if (activeProject) return <ProjectWorkspace project={activeProject} onHome={() => setActiveProject(null)} />;
  return <>
    {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}>蜈ｳ髣ｭ</button></div>}
    <ProjectHome
      projects={projects}
      settings={homeSettings}
      theme={theme}
      onCreate={createProject}
      onOpen={setActiveProject}
      onDelete={deleteProject}
      onUpdateSettings={updateHomeSettings}
      onToggleTheme={() => setTheme((current) => current === "dark" ? "light" : "dark")}
    />
  </>;
}
