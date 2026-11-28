import { useEffect, useState } from 'react';
import { addChannelMembers, createChannel, listConversations } from '../api/messages';
import { getProject } from '../api/projects';
import { Conversation, Project } from '../api/types';
import { readQueryCache, writeQueryCache } from './useApiQuery';

const STORAGE_KEY = 'brivent.projectChannels.v1';
const CONVERSATIONS_CACHE_KEY = 'conversations';

export interface ProjectChannelRef {
  channelId: string;
  channelName: string;
}

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

export function useProjectChannelsVersion(): number {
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

function readMap(): Record<string, ProjectChannelRef> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeMap(next: Record<string, ProjectChannelRef>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  notifyListeners();
}

export function getStoredProjectChannel(projectId: string): ProjectChannelRef | null {
  return readMap()[projectId] ?? null;
}

export function setStoredProjectChannel(projectId: string, ref: ProjectChannelRef): void {
  const map = readMap();
  writeMap({ ...map, [projectId]: ref });
}

export function clearStoredProjectChannel(projectId: string): void {
  const map = readMap();
  if (!(projectId in map)) return;
  const next = { ...map };
  delete next[projectId];
  writeMap(next);
}

/** Matches ChannelDialogs' slug rules so project names map cleanly to valid channel names. */
export function toProjectChannelSlug(projectName: string): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return slug || 'project-channel';
}

function cacheConversation(conversation: Conversation): void {
  const cached = readQueryCache<Conversation[]>(CONVERSATIONS_CACHE_KEY);
  if (!cached) return;
  writeQueryCache<Conversation[]>(CONVERSATIONS_CACHE_KEY, [
    conversation,
    ...cached.filter((c) => c.id !== conversation.id),
  ]);
}

function matchesProjectChannel(channel: Conversation, projectName: string, projectId: string): boolean {
  if (channel.kind !== 'CHANNEL' || !channel.name) return false;
  const slug = toProjectChannelSlug(projectName);
  const suffixed = `${slug}-${projectId.slice(-4).toLowerCase()}`;
  return channel.name === slug || channel.name === suffixed;
}

/**
 * Finds the project's channel from local mapping or the user's conversation list.
 * Returns null if no matching channel exists or isn't visible to the current user.
 */
export async function resolveProjectChannel(
  projectId: string,
  projectName?: string,
  signal?: AbortSignal,
): Promise<ProjectChannelRef | null> {
  const stored = getStoredProjectChannel(projectId);
  if (stored) return stored;

  try {
    const conversations = await listConversations(signal);
    if (!projectName) return null;
    const match = conversations.find((c) => matchesProjectChannel(c, projectName, projectId));
    if (!match || !match.name) return null;
    const ref = { channelId: match.id, channelName: match.name };
    setStoredProjectChannel(projectId, ref);
    return ref;
  } catch {
    return null;
  }
}

/**
 * Creates a private channel for a project and adds all assigned project members.
 * Falls back with a short ID suffix if another channel already uses the base slug.
 */
export async function ensureProjectChannel(
  project: Pick<Project, 'id' | 'name' | 'description' | 'members'>,
  currentUserId?: string,
  extraUserIds: string[] = [],
): Promise<ProjectChannelRef | null> {
  const existing = await resolveProjectChannel(project.id, project.name);
  if (existing) {
    const memberIds = [
      ...new Set([
        ...project.members.map((m) => m.id),
        ...extraUserIds,
      ].filter((id) => id !== currentUserId)),
    ];
    if (memberIds.length > 0) {
      await addChannelMembers(existing.channelId, memberIds).catch(() => null);
    }
    return existing;
  }

  const baseSlug = toProjectChannelSlug(project.name);
  const description = project.description?.trim() || `Project channel for ${project.name}`;
  const memberIds = [
    ...new Set([
      ...project.members.map((m) => m.id),
      ...extraUserIds,
    ].filter((id) => id !== currentUserId)),
  ];

  const tryCreate = (name: string) =>
    createChannel({
      name,
      description: description.slice(0, 500),
      visibility: 'PRIVATE',
      memberIds,
    });

  let created: Conversation;
  try {
    created = await tryCreate(baseSlug);
  } catch {
    const fallbackName = `${baseSlug.slice(0, 75)}-${project.id.slice(-4).toLowerCase()}`;
    created = await tryCreate(fallbackName);
  }

  cacheConversation(created);
  const ref = {
    channelId: created.id,
    channelName: created.name ?? baseSlug,
  };
  setStoredProjectChannel(project.id, ref);
  return ref;
}

/**
 * Adds newly assigned people to a project's channel. If the project has no channel yet and
 * the caller can create channels, creates it with the project's members + new assignees.
 */
export async function syncUsersToProjectChannel(options: {
  projectId: string;
  projectName?: string;
  project?: Pick<Project, 'id' | 'name' | 'description' | 'members'>;
  userIds: string[];
  currentUserId?: string;
  canCreateChannel?: boolean;
}): Promise<ProjectChannelRef | null> {
  const { projectId, projectName, project, userIds, currentUserId, canCreateChannel } = options;
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return null;

  const existing = await resolveProjectChannel(projectId, project?.name ?? projectName);
  if (existing) {
    const updated = await addChannelMembers(existing.channelId, uniqueIds);
    cacheConversation(updated);
    return existing;
  }

  if (canCreateChannel) {
    const targetProject = project ?? (await getProject(projectId).catch(() => undefined));
    if (targetProject) {
      return ensureProjectChannel(targetProject, currentUserId, uniqueIds);
    }
  }

  return null;
}
