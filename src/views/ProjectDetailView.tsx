import React, { useMemo, useState } from 'react';
import { ApiError, errorMessage } from '../api/client';
import { addProjectMembers, deleteProject, getProject, removeProjectMember } from '../api/projects';
import { listEveryTask, listOpenTasks } from '../api/tasks';
import { Project, ProjectTeam, Task } from '../api/types';
import { TaskRow } from '../components/dashboard/TaskRow';
import { ProjectFormPanel } from '../components/projects/ProjectFormPanel';
import {
  canManageProject,
  percentDone,
  ProjectStatusBadge,
  ProjectTile,
} from '../components/projects/ProjectParts';
import { ProjectTaskPanel } from '../components/projects/ProjectTaskPanel';
import { ProjectTeamModal } from '../components/projects/ProjectTeamModal';
import { AssigneePicker } from '../components/tasks/AssigneePicker';
import { AssigneeStack } from '../components/tasks/AssigneeStack';
import { TaskFormModal } from '../components/tasks/TaskFormModal';
import { AsyncState, ErrorState, LoadingState, NoAccess } from '../components/ui/AsyncState';
import { Avatar } from '../components/ui/Avatar';
import { Button, IconButton } from '../components/ui/Button';
import { Card, CardBody, CardHeader, StatCard } from '../components/ui/Card';
import { Chip } from '../components/ui/Chip';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Icon } from '../components/ui/Icon';
import { Menu } from '../components/ui/Menu';
import { Select } from '../components/ui/Select';
import { SegmentedControl, Tabs } from '../components/ui/Tabs';
import { useSession } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { nameAndTitle, personTitle } from '../lib/people';
import {
  clearStoredProjectChannel,
  ensureProjectChannel,
  ProjectChannelRef,
  resolveProjectChannel,
  syncUsersToProjectChannel,
  useProjectChannelsVersion,
} from '../lib/projectChannels';
import {
  addProjectTeam,
  clearProjectTeams,
  DEFAULT_TEAM_PRESETS,
  getMemberTeams,
  getProjectTeamConfig,
  getTaskTeamId,
  getTeamIcon,
  setTaskTeam,
  useProjectTeamsVersion,
} from '../lib/projectTeams';
import { isAssignee } from '../lib/tasks';
import { Link, navigate, useSearch } from '../lib/router';
import { useDetailTitle } from '../lib/pageTitle';
import { ApiQuery, useApiQuery } from '../lib/useApiQuery';
import { daysBetween, formatDayMonth, formatShortDate, watDayStart, weekStart } from '../lib/wat';

const VISIBLE_TASKS = 8;
const UNASSIGNED_TEAM = '__unassigned__';

const day = (date: string) => watDayStart(date);

function dateRange({ startDate, dueDate }: Project): string | null {
  if (startDate && dueDate) {
    return `${formatDayMonth(day(startDate), false)} to ${formatDayMonth(day(dueDate))}`;
  }
  if (dueDate) return `Target ${formatDayMonth(day(dueDate))}`;
  return startDate ? `Started ${formatDayMonth(day(startDate))}` : null;
}

function targetHint(project: Project): string {
  if (!project.dueDate) return 'Since Monday';
  const days = daysBetween(new Date(), day(project.dueDate));
  if (days < 0) return 'Target date has passed';
  if (days < 7) return `Target in ${days} ${days === 1 ? 'day' : 'days'}`;
  const weeks = Math.round(days / 7);
  return `Target in ${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
}

interface TaskMoveMenuProps {
  task: Task;
  projectId: string;
  teams: ProjectTeam[];
  currentTeamId: string | null;
}

const TaskMoveMenu: React.FC<TaskMoveMenuProps> = ({
  task,
  projectId,
  teams,
  currentTeamId,
}) => {
  const toast = useToast();
  if (teams.length === 0) return null;

  return (
    <Menu
      label={`Assign team for ${task.title}`}
      items={[
        ...teams.map((team) => ({
          label: `${team.id === currentTeamId ? '✓ ' : ''}${team.name}`,
          icon: getTeamIcon(team.name),
          onSelect: () => {
            setTaskTeam(projectId, task.id, team.id);
            toast.success(`Moved to ${team.name}.`);
          },
        })),
        ...(currentTeamId
          ? [
              {
                label: 'Remove from team',
                icon: 'link_off' as const,
                onSelect: () => {
                  setTaskTeam(projectId, task.id, null);
                  toast.success('Moved to General tasks.');
                },
              },
            ]
          : []),
      ]}
    />
  );
};

interface TasksCardProps {
  project: Project;
  query: ApiQuery<{ open: Task[]; done: Task[] }>;
  teams: ProjectTeam[];
  selectedTeamId: string;
  onSelectTeamId: (teamId: string) => void;
  canManage: boolean;
  canCreate: boolean;
  onNewTask: (teamId?: string) => void;
  onAddTeam: () => void;
  onEditTeam: (team: ProjectTeam) => void;
}

const TasksCard: React.FC<TasksCardProps> = ({
  project,
  query,
  teams,
  selectedTeamId,
  onSelectTeamId,
  canManage,
  canCreate,
  onNewTask,
  onAddTeam,
  onEditTeam,
}) => {
  const { can } = useSession();
  const toast = useToast();
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [viewMode, setViewMode] = useState<'byTeam' | 'list'>('byTeam');
  const [assignee, setAssignee] = useState('');

  const open = query.data?.open ?? [];
  const done = query.data?.done ?? [];
  const baseTasks = tab === 'open' ? open : done;
  const assigneeFiltered = baseTasks.filter(
    (task) => !assignee || isAssignee(task, assignee),
  );

  const tasks = assigneeFiltered.filter((task) => {
    if (!selectedTeamId) return true;
    const taskTeamId = getTaskTeamId(project.id, task);
    if (selectedTeamId === UNASSIGNED_TEAM) return !taskTeamId;
    return taskTeamId === selectedTeamId;
  });

  // Members can't open everyone's list on the Tasks page, so they see them all here.
  const canSeeAll = can('viewAllTasks');
  const visible = canSeeAll ? tasks.slice(0, VISIBLE_TASKS) : tasks;

  const people = project.members.map(({ id, name }) => ({ value: id, label: name }));
  const teamMap = new Map(teams.map((t) => [t.id, t]));
  const memberMap = new Map(project.members.map((m) => [m.id, m]));

  // Group tasks by team
  const groupedSections = useMemo(() => {
    const sections: {
      team: ProjectTeam | null;
      tasks: Task[];
      members: Project['members'];
    }[] = [];

    const visibleTeams =
      selectedTeamId && selectedTeamId !== UNASSIGNED_TEAM
        ? teams.filter((t) => t.id === selectedTeamId)
        : selectedTeamId === UNASSIGNED_TEAM
          ? []
          : teams;

    for (const team of visibleTeams) {
      const teamTasks = assigneeFiltered.filter(
        (task) => getTaskTeamId(project.id, task) === team.id,
      );
      const teamMembers = team.memberIds
        .map((id) => memberMap.get(id))
        .filter((m): m is Project['members'][number] => Boolean(m));
      sections.push({ team, tasks: teamTasks, members: teamMembers });
    }

    if (!selectedTeamId || selectedTeamId === UNASSIGNED_TEAM) {
      const generalTasks = assigneeFiltered.filter((task) => {
        const tid = getTaskTeamId(project.id, task);
        return !tid || !teamMap.has(tid);
      });
      if (generalTasks.length > 0 || teams.length === 0) {
        sections.push({ team: null, tasks: generalTasks, members: [] });
      }
    }

    return sections;
  }, [teams, assigneeFiltered, selectedTeamId, project.id, memberMap, teamMap]);

  const handleQuickPreset = (preset: string) => {
    const created = addProjectTeam(project.id, preset);
    toast.success(`Added ${created.name} team.`);
  };

  return (
    <Card>
      <div className="px-4 sm:px-5 pt-2 flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <Tabs<'open' | 'done'>
          label="Project tasks"
          tabs={[
            { value: 'open', label: 'Open tasks', count: open.length },
            { value: 'done', label: 'Done', count: done.length },
          ]}
          value={tab}
          onChange={setTab}
        />
        <div className="flex flex-wrap items-center gap-2 pb-2">
          <SegmentedControl<'byTeam' | 'list'>
            label="Task layout"
            options={[
              { value: 'byTeam', label: 'By team', icon: 'groups' },
              { value: 'list', label: 'List', icon: 'view_list' },
            ]}
            value={viewMode}
            onChange={setViewMode}
          />
          {teams.length > 0 && (
            <div className="w-40">
              <Select
                label="Filter by team"
                hideLabel
                value={selectedTeamId}
                options={[
                  { value: '', label: 'All teams' },
                  ...teams.map((t) => ({ value: t.id, label: t.name })),
                  { value: UNASSIGNED_TEAM, label: 'General tasks' },
                ]}
                onChange={(e) => onSelectTeamId(e.target.value)}
              />
            </div>
          )}
          <div className="w-36">
            <Select
              label="Filter by assignee"
              hideLabel
              value={assignee}
              options={[{ value: '', label: 'Everyone' }, ...people]}
              onChange={(e) => setAssignee(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Quick team setup bar when project has no teams yet */}
      {canManage && teams.length === 0 && (
        <div className="px-4 sm:px-5 py-3 bg-surface-2 border-b border-border flex flex-wrap items-center gap-2">
          <span className="text-small text-text-2 font-medium flex items-center gap-1.5 mr-1">
            <Icon name="groups" size="sm" />
            Add teams:
          </span>
          {DEFAULT_TEAM_PRESETS.slice(0, 3).map((preset) => (
            <Chip key={preset} onClick={() => handleQuickPreset(preset)}>
              <Icon name="add" size="sm" />
              {preset}
            </Chip>
          ))}
          <Button size="sm" variant="ghost" icon="add" onClick={onAddTeam}>
            Custom team
          </Button>
        </div>
      )}

      <AsyncState
        query={query}
        loadingLabel="Loading tasks…"
        errorTitle="Couldn't load tasks"
        isEmpty={() => tasks.length === 0 && (viewMode === 'list' || teams.length === 0)}
        empty={
          <div className="card-pad text-center text-text-2">
            <p className="mb-3">
              {assignee || selectedTeamId || tab === 'done' ? 'Nothing here.' : 'No tasks yet'}
            </p>
            {canCreate && tab === 'open' && !assignee && !selectedTeamId && (
              <Button variant="secondary" icon="add" onClick={() => onNewTask()}>
                New task
              </Button>
            )}
          </div>
        }
      >
        {() =>
          viewMode === 'byTeam' && teams.length > 0 ? (
            <div className="divide-y divide-border">
              {groupedSections.map(({ team, tasks: sectionTasks, members }) => {
                const sectionKey = team?.id ?? UNASSIGNED_TEAM;
                const sectionName = team ? team.name : 'General tasks (no team)';
                return (
                  <section key={sectionKey} aria-label={sectionName}>
                    <div className="px-4 sm:px-5 py-2.5 bg-surface-2 flex flex-wrap items-center justify-between gap-2 border-b border-border">
                      <div className="flex items-center gap-2 min-w-0">
                        <Icon
                          name={team ? getTeamIcon(team.name) : 'folder_open'}
                          size="sm"
                          className="text-brand shrink-0"
                        />
                        <h3 className="text-body font-semibold text-text truncate">
                          {sectionName}
                        </h3>
                        <span className="count">{sectionTasks.length}</span>
                        {members.length > 0 && (
                          <span className="hidden sm:inline-flex ml-1">
                            <AssigneeStack people={members} size="xs" />
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {team && canManage && (
                          <IconButton
                            icon="edit"
                            size="sm"
                            label={`Edit ${team.name} team`}
                            onClick={() => onEditTeam(team)}
                          />
                        )}
                        {team && canCreate && tab === 'open' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon="add"
                            onClick={() => onNewTask(team.id)}
                          >
                            Add task
                          </Button>
                        )}
                      </div>
                    </div>

                    {sectionTasks.length === 0 ? (
                      <div className="px-4 sm:px-5 py-4 text-small text-text-3 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          No {tab === 'open' ? 'open' : 'completed'} tasks in {sectionName}.
                        </span>
                        {team && canCreate && tab === 'open' && (
                          <button
                            type="button"
                            className="text-brand font-semibold hover:underline"
                            onClick={() => onNewTask(team.id)}
                          >
                            + Assign a task
                          </button>
                        )}
                      </div>
                    ) : (
                      <ul className="divide-y divide-border">
                        {sectionTasks.map((task) => (
                          <TaskRow
                            key={task.id}
                            task={task}
                            to={`/projects/${project.id}?task=${task.id}`}
                            showAssignee
                            stacked
                            showPriority
                            showTeam={false}
                            trailingAction={
                              canManage || canCreate ? (
                                <TaskMoveMenu
                                  task={task}
                                  projectId={project.id}
                                  teams={teams}
                                  currentTeamId={getTaskTeamId(project.id, task)}
                                />
                              ) : undefined
                            }
                          />
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border">
                {visible.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    to={`/projects/${project.id}?task=${task.id}`}
                    showAssignee
                    stacked
                    showPriority
                    showTeam
                  />
                ))}
              </ul>
              {canSeeAll && tasks.length > visible.length && (
                <div className="card-foot">
                  <Link
                    to={`/tasks?view=all&project=${project.id}${tab === 'open' ? '&preset=open' : '&status=DONE'}`}
                    className="font-semibold"
                  >
                    See all {tasks.length} in Tasks
                  </Link>
                </div>
              )}
            </>
          )
        }
      </AsyncState>
    </Card>
  );
};

const TeamsCard: React.FC<{
  project: Project;
  teams: ProjectTeam[];
  openTasks: Task[];
  selectedTeamId: string;
  onSelectTeamId: (teamId: string) => void;
  canManage: boolean;
  onAddTeam: () => void;
  onEditTeam: (team: ProjectTeam) => void;
}> = ({
  project,
  teams,
  openTasks,
  selectedTeamId,
  onSelectTeamId,
  canManage,
  onAddTeam,
  onEditTeam,
}) => {
  const toast = useToast();
  const memberMap = new Map(project.members.map((m) => [m.id, m]));

  const openCountForTeam = (teamId: string) =>
    openTasks.filter((task) => getTaskTeamId(project.id, task) === teamId).length;

  return (
    <Card>
      <CardHeader>
        <h2 className="t-h3 flex items-center gap-2">
          Teams <span className="count">{teams.length}</span>
        </h2>
        {canManage && (
          <Button variant="ghost" size="sm" icon="add" onClick={onAddTeam}>
            Add team
          </Button>
        )}
      </CardHeader>

      {teams.length === 0 ? (
        <CardBody className="space-y-3">
          <p className="text-small text-text-2">
            {canManage
              ? 'Group members and tasks into teams like Backend Development, Frontend Development, and Designers.'
              : 'No teams configured on this project yet.'}
          </p>
          {canManage && (
            <div className="flex flex-wrap gap-1.5">
              {DEFAULT_TEAM_PRESETS.slice(0, 3).map((preset) => (
                <Chip
                  key={preset}
                  onClick={() => {
                    const created = addProjectTeam(project.id, preset);
                    toast.success(`Added ${created.name} team.`);
                  }}
                >
                  <Icon name="add" size="sm" />
                  {preset}
                </Chip>
              ))}
            </div>
          )}
        </CardBody>
      ) : (
        <ul className="divide-y divide-border">
          {teams.map((team) => {
            const isSelected = selectedTeamId === team.id;
            const teamMembers = team.memberIds
              .map((id) => memberMap.get(id))
              .filter((m): m is Project['members'][number] => Boolean(m));
            const openCount = openCountForTeam(team.id);

            return (
              <li
                key={team.id}
                className={`li ${isSelected ? 'bg-brand-50' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTeamId(isSelected ? '' : team.id)}
                  className="flex items-center gap-3 min-w-0 grow text-left bg-transparent border-0 p-0 cursor-pointer"
                >
                  <span className="av a1">
                    <Icon name={getTeamIcon(team.name)} size="sm" />
                  </span>
                  <div className="min-w-0 grow">
                    <p className="title truncate">{team.name}</p>
                    <p className="text-small text-text-2">
                      {teamMembers.length} {teamMembers.length === 1 ? 'member' : 'members'} ·{' '}
                      {openCount} open
                    </p>
                  </div>
                </button>
                {teamMembers.length > 0 && (
                  <AssigneeStack people={teamMembers} size="xs" />
                )}
                {canManage && (
                  <IconButton
                    icon="edit"
                    size="sm"
                    label={`Edit ${team.name}`}
                    onClick={() => onEditTeam(team)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
};

const MembersCard: React.FC<{
  project: Project;
  openTasks: Task[];
  canManage: boolean;
  onChanged: () => void;
}> = ({ project, openTasks, canManage, onChanged }) => {
  const { user, can } = useSession();
  const toast = useToast();
  const [isAdding, setIsAdding] = useState(false);
  const [removing, setRemoving] = useState<Project['members'][number] | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const openCount = (id: string) => openTasks.filter((task) => isAssignee(task, id)).length;

  const add = async (id: string) => {
    setIsBusy(true);
    try {
      const updatedProject = await addProjectMembers(project.id, [id]);
      const channel = await syncUsersToProjectChannel({
        projectId: project.id,
        project: updatedProject,
        userIds: [id],
        currentUserId: user.id,
        canCreateChannel: can('createChannel'),
      }).catch(() => null);
      if (channel) {
        toast.success(`Added to project and #${channel.channelName}.`);
      }
      setIsAdding(false);
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setIsBusy(true);
    try {
      await removeProjectMember(project.id, removing.id);
      toast.success(`${removing.name} has been removed.`);
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setIsBusy(false);
      setRemoving(null);
    }
  };

  return (
    // Not a Card: the people picker's list has to overflow it.
    <section className="card">
      <CardHeader>
        <h2 className="t-h3 flex items-center gap-2">
          Members <span className="count">{project.members.length}</span>
        </h2>
        {canManage && (
          <Button variant="ghost" size="sm" icon="person_add" onClick={() => setIsAdding(!isAdding)}>
            Add
          </Button>
        )}
      </CardHeader>
      {isAdding && (
        <div className="p-4 border-b border-border">
          <AssigneePicker
            label="Add a member"
            allowNone={false}
            placeholder="Search by name"
            value={null}
            excludeIds={project.members.map((member) => member.id)}
            onChange={(person) => person && !isBusy && add(person.id)}
          />
        </div>
      )}
      <ul className="divide-y divide-border">
        {project.members.map((member) => {
          const isOwner = member.id === project.owner.id;
          const memberTeams = getMemberTeams(project.id, member.id, project.teams);
          const teamNames = memberTeams.map((t) => t.name).join(', ');
          const roleOrTitle = personTitle(member);
          return (
            <li key={member.id} className="li">
              <Avatar name={member.name} id={member.id} avatar={member.avatar} />
              <div className="min-w-0 grow">
                <p className="title truncate">{member.name}</p>
                <p className="text-small text-text-2 truncate">
                  {isOwner ? 'Owner · ' : ''}
                  {teamNames || roleOrTitle}
                  {!isOwner && ` · ${openCount(member.id)} open`}
                </p>
              </div>
              {canManage && !isOwner && (
                <IconButton
                  icon="person_off"
                  size="sm"
                  label={`Remove ${member.name}`}
                  onClick={() => setRemoving(member)}
                />
              )}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        isOpen={removing !== null}
        title={`Remove ${removing?.name}?`}
        description="Their tasks stay in the project. They'll lose access unless a task is assigned to them."
        confirmLabel="Remove"
        confirmVariant="danger"
        isLoading={isBusy}
        onConfirm={remove}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
};

const AboutCard: React.FC<{
  project: Project;
  channel: ProjectChannelRef | null;
  canCreateChannel: boolean;
  onChannelCreated: () => void;
}> = ({ project, channel, canCreateChannel, onChannelCreated }) => {
  const { user } = useSession();
  const toast = useToast();
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);

  const handleCreateChannel = async () => {
    setIsCreatingChannel(true);
    try {
      const created = await ensureProjectChannel(project, user.id);
      if (created) {
        toast.success(`Created #${created.channelName} with project members.`);
        onChannelCreated();
      }
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setIsCreatingChannel(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <h2 className="t-h3">About</h2>
      </CardHeader>
      <CardBody className="space-y-3">
        {project.description && (
          <p className="whitespace-pre-wrap break-words">{project.description}</p>
        )}
        <dl className="grid grid-cols-[96px_1fr] gap-y-1.5 text-small">
          {project.startDate && (
            <>
              <dt className="text-text-2">Started</dt>
              <dd>{formatShortDate(day(project.startDate))}</dd>
            </>
          )}
          {project.dueDate && (
            <>
              <dt className="text-text-2">Target</dt>
              <dd>{formatShortDate(day(project.dueDate))}</dd>
            </>
          )}
          <dt className="text-text-2">Owner</dt>
          <dd>{nameAndTitle(project.owner)}</dd>
          {channel && (
            <>
              <dt className="text-text-2">Channel</dt>
              <dd className="min-w-0 truncate">
                <Link
                  to={`/messages/${channel.channelId}`}
                  className="inline-flex items-center gap-1 font-semibold"
                >
                  <Icon name="tag" size="sm" />
                  {channel.channelName}
                </Link>
              </dd>
            </>
          )}
        </dl>
        {!channel && canCreateChannel && (
          <Button
            size="sm"
            variant="secondary"
            icon="tag"
            isLoading={isCreatingChannel}
            onClick={handleCreateChannel}
          >
            Create project channel
          </Button>
        )}
      </CardBody>
    </Card>
  );
};

const ProjectPage: React.FC<{ project: Project; onChanged: () => void }> = ({
  project,
  onChanged,
}) => {
  const { user, can } = useSession();
  const toast = useToast();
  const [isEditing, setIsEditing] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [taskModalTeamId, setTaskModalTeamId] = useState<string | null>(null);
  const [isCreatingTask, setIsCreatingTask] = useState(false);
  const [teamModalState, setTeamModalState] = useState<{ open: boolean; team?: ProjectTeam }>({
    open: false,
  });
  const [selectedTeamId, setSelectedTeamId] = useState('');

  useProjectTeamsVersion();
  const channelVersion = useProjectChannelsVersion();
  const { teams } = getProjectTeamConfig(project.id, project.teams);

  const canManage = canManageProject(project, user.id, can);
  const canCreateTask = can('createTask') && project.status !== 'COMPLETED';

  const channelQuery = useApiQuery(
    (signal) =>
      can('useMessages')
        ? resolveProjectChannel(project.id, project.name, signal)
        : Promise.resolve(null),
    [project.id, project.name, channelVersion],
  );
  const projectChannel = channelQuery.data ?? null;

  const tasks = useApiQuery(
    async (signal) => {
      const filters = { projectId: project.id };
      const [open, done] = await Promise.all([
        listOpenTasks('all', filters, signal),
        listEveryTask('all', { ...filters, status: 'DONE' }, signal),
      ]);
      return { open, done };
    },
    [project.id, project.updatedAt],
  );

  const search = useSearch();
  const openedTaskId = new URLSearchParams(search).get('task');

  const open = useMemo(() => tasks.data?.open ?? [], [tasks.data]);
  const openedTask = useMemo(
    () =>
      openedTaskId
        ? [...(tasks.data?.open ?? []), ...(tasks.data?.done ?? [])].find(
            (t) => t.id === openedTaskId,
          ) ?? null
        : null,
    [openedTaskId, tasks.data],
  );
  const since = weekStart().toISOString();
  const doneThisWeek = tasks.data?.done.filter(
    (task) => task.completedAt && task.completedAt >= since,
  ).length;
  const working = new Set(open.flatMap((task) => task.assignees.map(({ id }) => id))).size;
  const blocked = open.filter((task) => task.status === 'BLOCKED').length;
  const range = dateRange(project);
  const list = `/tasks?view=all&project=${project.id}`;
  const linkIfManager = (to: string) => (can('viewAllTasks') ? to : undefined);

  const openNewTask = (teamId?: string) => {
    setTaskModalTeamId(teamId ?? null);
    setIsCreatingTask(true);
  };

  const handleDeleteProject = async () => {
    setIsDeleting(true);
    try {
      await deleteProject(project.id);
      clearProjectTeams(project.id);
      clearStoredProjectChannel(project.id);
      toast.success('Project deleted.');
      navigate('/projects', { replace: true });
    } catch (error) {
      setIsDeleting(false);
      setIsConfirmingDelete(false);
      if (error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND') {
        toast.error(
          'Backend does not expose DELETE /api/projects/:id yet. Add that route on the server to delete projects.',
        );
      } else {
        toast.error(errorMessage(error));
      }
    }
  };

  return (
    <>
      <Link to="/projects" className="inline-flex items-center gap-1 font-semibold mb-3">
        <Icon name="arrow_back" size="sm" />
        Projects
      </Link>

      <div className="mb-5 flex flex-wrap items-start gap-4">
        <ProjectTile project={project} large />
        <div className="min-w-0 grow basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="t-h1 break-words">{project.name}</h1>
            <ProjectStatusBadge status={project.status} />
          </div>
          <p className="text-text-2 break-words">
            Owner <span className="font-semibold text-text">{project.owner.name}</span>
            {range && ` · ${range}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {projectChannel && (
            <Link
              to={`/messages/${projectChannel.channelId}`}
              className="btn btn-secondary"
            >
              <Icon name="tag" size="sm" />
              {projectChannel.channelName}
            </Link>
          )}
          {canManage && (
            <Button variant="secondary" icon="edit" onClick={() => setIsEditing(true)}>
              Edit project
            </Button>
          )}
          {canCreateTask && (
            <Button icon="add" onClick={() => openNewTask()}>
              New task
            </Button>
          )}
          {canManage && (
            <Button variant="danger-ghost" onClick={() => setIsConfirmingDelete(true)}>
              Delete
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 mb-5">
        <StatCard
          label="Progress"
          value={`${percentDone(project)}%`}
          hint={
            <>
              <span className="bar block mb-1.5">
                <i style={{ width: `${percentDone(project)}%` }} />
              </span>
              {project.progress.done} of {project.progress.total} tasks done
            </>
          }
        />
        <StatCard
          label="Open"
          icon="radio_button_unchecked"
          value={project.progress.total - project.progress.done}
          hint={`${working} ${working === 1 ? 'person' : 'people'} working`}
          to={linkIfManager(`${list}&preset=open`)}
        />
        <StatCard
          label="Overdue"
          icon="schedule"
          value={project.progress.overdue}
          hint={`${blocked} blocked`}
          attention={project.progress.overdue > 0}
          to={linkIfManager(`${list}&overdue=true`)}
        />
        <StatCard
          label="Done this week"
          icon="check_circle"
          value={doneThisWeek ?? '–'}
          hint={targetHint(project)}
          to={linkIfManager(`${list}&preset=doneThisWeek`)}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px] items-start">
        <div className="min-w-0">
          <TasksCard
            project={project}
            query={tasks}
            teams={teams}
            selectedTeamId={selectedTeamId}
            onSelectTeamId={setSelectedTeamId}
            canManage={canManage}
            canCreate={canCreateTask}
            onNewTask={openNewTask}
            onAddTeam={() => setTeamModalState({ open: true })}
            onEditTeam={(team) => setTeamModalState({ open: true, team })}
          />
        </div>
        <div className="space-y-5 min-w-0">
          <TeamsCard
            project={project}
            teams={teams}
            openTasks={open}
            selectedTeamId={selectedTeamId}
            onSelectTeamId={setSelectedTeamId}
            canManage={canManage}
            onAddTeam={() => setTeamModalState({ open: true })}
            onEditTeam={(team) => setTeamModalState({ open: true, team })}
          />
          <MembersCard
            project={project}
            openTasks={open}
            canManage={canManage}
            onChanged={onChanged}
          />
          <AboutCard
            project={project}
            channel={projectChannel}
            canCreateChannel={canManage && can('createChannel')}
            onChannelCreated={channelQuery.reload}
          />
        </div>
      </div>

      {isEditing && (
        <ProjectFormPanel
          project={project}
          onClose={() => setIsEditing(false)}
          onSaved={() => {
            setIsEditing(false);
            onChanged();
          }}
        />
      )}

      {teamModalState.open && (
        <ProjectTeamModal
          project={project}
          team={teamModalState.team}
          onClose={() => setTeamModalState({ open: false })}
        />
      )}

      {isCreatingTask && (
        <TaskFormModal
          prefill={{
            projectId: project.id,
            ...(taskModalTeamId ? { teamId: taskModalTeamId } : {}),
          }}
          onClose={() => setIsCreatingTask(false)}
          onSaved={(task) => {
            setIsCreatingTask(false);
            tasks.reload();
            onChanged();
            navigate(`/projects/${project.id}?task=${task.id}`);
          }}
        />
      )}

      <ProjectTaskPanel
        project={project}
        teams={teams}
        taskId={openedTaskId}
        initialTask={openedTask}
        onClose={() => navigate(`/projects/${project.id}`, { replace: true })}
        onProjectChanged={() => {
          tasks.reload();
          onChanged();
        }}
      />

      <ConfirmDialog
        isOpen={isConfirmingDelete}
        title="Delete project?"
        description={`"${project.name}" will be permanently deleted. This can't be undone.`}
        confirmLabel="Delete project"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleDeleteProject}
        onClose={() => setIsConfirmingDelete(false)}
      />
    </>
  );
};

export const ProjectDetailView: React.FC<{ projectId: string }> = ({ projectId }) => {
  const query = useApiQuery((signal) => getProject(projectId, signal), [projectId], 'project');
  useDetailTitle(query.data?.name);

  if (query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 400)) {
    return (
      <NoAccess
        title="You're not on this project"
        description="Only members and managers can open it. Ask the owner to add you."
        backTo="/projects"
        backLabel="All projects"
      />
    );
  }
  if (query.error instanceof ApiError && query.error.isForbidden) return <NoAccess />;
  if (query.error) {
    return (
      <ErrorState
        title="Couldn't load this project"
        message="Something went wrong. Your projects are safe."
        onRetry={query.reload}
      />
    );
  }
  if (!query.data) return <LoadingState label="Loading the project…" />;
  return <ProjectPage project={query.data} onChanged={query.reload} />;
};
