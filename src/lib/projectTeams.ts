import { useEffect, useState } from 'react';
import { Project, ProjectTeam, Task } from '../api/types';
import { IconName } from '../components/ui/iconNames';

const STORAGE_PREFIX = 'brivent.projectTeams.v1.';

export interface StoredProjectTeams {
  teams: ProjectTeam[];
  /** Maps taskId -> teamId */
  taskTeams: Record<string, string>;
}

export const DEFAULT_TEAM_PRESETS = [
  'Backend Development',
  'Frontend Development',
  'Designers',
  'Mobile Development',
  'QA & Testing',
  'Product & Operations',
] as const;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

/** Subscribes to team/task-team changes so cards across the page refresh immediately. */
export function useProjectTeamsVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const onUpdate = () => setVersion((v) => v + 1);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);
  return version;
}

function readRaw(projectId: string): StoredProjectTeams {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + projectId);
    if (!raw) return { teams: [], taskTeams: {} };
    const parsed = JSON.parse(raw) as Partial<StoredProjectTeams>;
    return {
      teams: Array.isArray(parsed.teams) ? parsed.teams : [],
      taskTeams: parsed.taskTeams && typeof parsed.taskTeams === 'object' ? parsed.taskTeams : {},
    };
  } catch {
    return { teams: [], taskTeams: {} };
  }
}

function writeRaw(projectId: string, data: StoredProjectTeams): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + projectId, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors; in-memory UI still handles current session cleanly.
  }
  notifyListeners();
}

function slugId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return `team-${slug || 'custom'}-${Date.now().toString(36).slice(-4)}`;
}

/** Returns teams & task assignments for a project, merging any backend-provided teams. */
export function getProjectTeamConfig(
  projectId: string,
  backendTeams?: ProjectTeam[],
): StoredProjectTeams {
  const stored = readRaw(projectId);
  if (!backendTeams || backendTeams.length === 0) {
    return stored;
  }
  const merged = new Map<string, ProjectTeam>();
  for (const team of backendTeams) merged.set(team.id, team);
  for (const team of stored.teams) merged.set(team.id, team);
  return { teams: [...merged.values()], taskTeams: stored.taskTeams };
}

export function getProjectTeams(project: Pick<Project, 'id' | 'teams'>): ProjectTeam[] {
  return getProjectTeamConfig(project.id, project.teams).teams;
}

export function addProjectTeam(
  projectId: string,
  name: string,
  memberIds: string[] = [],
): ProjectTeam {
  const cleanName = name.trim();
  const current = readRaw(projectId);
  const existing = current.teams.find(
    (team) => team.name.toLowerCase() === cleanName.toLowerCase(),
  );
  if (existing) return existing;

  const team: ProjectTeam = {
    id: slugId(cleanName),
    name: cleanName,
    memberIds: [...new Set(memberIds)],
  };
  writeRaw(projectId, {
    ...current,
    teams: [...current.teams, team],
  });
  return team;
}

export function initializeProjectTeams(projectId: string, teamNames: string[]): void {
  const current = readRaw(projectId);
  const existingLower = new Set(current.teams.map((t) => t.name.toLowerCase()));
  const added: ProjectTeam[] = [];
  for (const rawName of teamNames) {
    const clean = rawName.trim();
    if (!clean || existingLower.has(clean.toLowerCase())) continue;
    existingLower.add(clean.toLowerCase());
    added.push({
      id: slugId(clean),
      name: clean,
      memberIds: [],
    });
  }
  if (added.length > 0) {
    writeRaw(projectId, { ...current, teams: [...current.teams, ...added] });
  }
}

export function updateProjectTeam(
  projectId: string,
  teamId: string,
  updates: Partial<Pick<ProjectTeam, 'name' | 'memberIds'>>,
): void {
  const current = readRaw(projectId);
  const nextTeams = current.teams.map((team) =>
    team.id === teamId
      ? {
          ...team,
          ...(updates.name !== undefined && { name: updates.name.trim() }),
          ...(updates.memberIds !== undefined && { memberIds: [...new Set(updates.memberIds)] }),
        }
      : team,
  );
  writeRaw(projectId, { ...current, teams: nextTeams });
}

export function deleteProjectTeam(projectId: string, teamId: string): void {
  const current = readRaw(projectId);
  const nextTeams = current.teams.filter((team) => team.id !== teamId);
  const nextTaskTeams: Record<string, string> = {};
  for (const [taskId, assignedTeamId] of Object.entries(current.taskTeams)) {
    if (assignedTeamId !== teamId) nextTaskTeams[taskId] = assignedTeamId;
  }
  writeRaw(projectId, { teams: nextTeams, taskTeams: nextTaskTeams });
}

export function clearProjectTeams(projectId: string): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + projectId);
  } catch {
    // Ignore storage errors.
  }
  notifyListeners();
}

export function setTaskTeam(projectId: string, taskId: string, teamId: string | null): void {
  const current = readRaw(projectId);
  const nextTaskTeams = { ...current.taskTeams };
  if (teamId) {
    nextTaskTeams[taskId] = teamId;
  } else {
    delete nextTaskTeams[taskId];
  }
  writeRaw(projectId, { ...current, taskTeams: nextTaskTeams });
}

/** Resolves a task's team ID on its project, checking backend field first then local store. */
export function getTaskTeamId(
  projectId: string | null | undefined,
  task: Pick<Task, 'id' | 'teamId' | 'team'>,
): string | null {
  if (task.teamId) return task.teamId;
  if (task.team?.id) return task.team.id;
  if (!projectId) return null;
  const stored = readRaw(projectId);
  return stored.taskTeams[task.id] ?? null;
}

/** Resolves the team object for a task, returning null if unassigned. */
export function getTaskTeam(task: Pick<Task, 'id' | 'projectId' | 'teamId' | 'team'>): ProjectTeam | null {
  if (task.team) return { id: task.team.id, name: task.team.name, memberIds: [] };
  if (!task.projectId) return null;
  const config = readRaw(task.projectId);
  const teamId = task.teamId ?? config.taskTeams[task.id];
  if (!teamId) return null;
  return config.teams.find((t) => t.id === teamId) ?? null;
}

/** Suggests a team name from a user's position or department when auto-grouping. */
export function getMemberTeams(projectId: string, userId: string, backendTeams?: ProjectTeam[]): ProjectTeam[] {
  const { teams } = getProjectTeamConfig(projectId, backendTeams);
  return teams.filter((team) => team.memberIds.includes(userId));
}

/** Picks an intuitive Material Symbol icon for a project team name. */
export function getTeamIcon(name: string): IconName {
  const lower = name.toLowerCase();
  if (lower.includes('back')) return 'database';
  if (lower.includes('front') || lower.includes('web')) return 'code';
  if (lower.includes('design') || lower.includes('ui') || lower.includes('ux')) return 'palette';
  if (lower.includes('qa') || lower.includes('test')) return 'fact_check';
  if (lower.includes('mobile') || lower.includes('ios') || lower.includes('android')) return 'widgets';
  return 'groups';
}
