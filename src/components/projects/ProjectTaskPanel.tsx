import React, { useState } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import { deleteTask, getTask, updateTaskStatus } from '../../api/tasks';
import { Project, ProjectTeam, STATUS_LABELS, Task, TASK_STATUSES, TaskStatus } from '../../api/types';
import { useSession } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { nameAndTitle } from '../../lib/people';
import { getTaskTeamId, setTaskTeam, useProjectTeamsVersion } from '../../lib/projectTeams';
import { Link } from '../../lib/router';
import { canChangeStatus, canComment, canEditDetails, formatDateTime } from '../../lib/tasks';
import { useApiQuery } from '../../lib/useApiQuery';
import { TaskAssignees } from '../tasks/TaskAssignees';
import { TaskComments } from '../tasks/TaskComments';
import { TaskFormModal } from '../tasks/TaskFormModal';
import { AsyncState } from '../ui/AsyncState';
import { PriorityBadge, StatusBadge } from '../ui/badges';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { Select } from '../ui/Select';
import { SidePanel } from '../ui/SidePanel';

const STATUS_OPTIONS = TASK_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] }));

interface ProjectTaskPanelProps {
  project: Project;
  teams: ProjectTeam[];
  taskId: string | null;
  /** Optional cached task from the project list for instant rendering while refreshing. */
  initialTask?: Task | null;
  onClose: () => void;
  onProjectChanged: () => void;
}

const TaskPanelBody: React.FC<{
  project: Project;
  teams: ProjectTeam[];
  task: Task;
  onChanged: () => void;
  onOptimistic: (changes: Partial<Task>) => void;
  onDeleted: () => void;
}> = ({ project, teams, task, onChanged, onOptimistic, onDeleted }) => {
  const { user, can } = useSession();
  const toast = useToast();
  useProjectTeamsVersion();

  const [isEditing, setIsEditing] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isChangingStatus, setIsChangingStatus] = useState(false);

  const canEdit = canEditDetails(task, user.id, can) || can('assignTask');
  const currentTeamId = getTaskTeamId(project.id, task) ?? '';

  const handleStatusChange = async (status: TaskStatus) => {
    const previous = task.status;
    setIsChangingStatus(true);
    onOptimistic({ status });
    try {
      await updateTaskStatus(task.id, status);
      toast.success(`Moved to ${STATUS_LABELS[status]}.`);
      onChanged();
    } catch (error) {
      onOptimistic({ status: previous });
      toast.error(`${errorMessage(error)} It's back to ${STATUS_LABELS[previous]}.`);
    } finally {
      setIsChangingStatus(false);
    }
  };

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      await deleteTask(task.id);
      toast.success('Task deleted.');
      setIsConfirmingDelete(false);
      onDeleted();
    } catch (error) {
      toast.error(errorMessage(error));
      setIsDeleting(false);
      setIsConfirmingDelete(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={task.status} />
        <PriorityBadge priority={task.priority} />
        {task.isOverdue && (
          <span className="overdue">
            <Icon name="schedule" size="sm" />
            Overdue
          </span>
        )}
      </div>

      {(canEdit || can('deleteTask')) && (
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button size="sm" variant="secondary" icon="edit" onClick={() => setIsEditing(true)}>
              Edit task
            </Button>
          )}
          {can('deleteTask') && (
            <Button
              size="sm"
              variant="danger-ghost"
              icon="delete"
              onClick={() => setIsConfirmingDelete(true)}
            >
              Delete
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {canChangeStatus(task, user.id, can) && (
          <Select
            label="Status"
            value={task.status}
            options={STATUS_OPTIONS}
            disabled={isChangingStatus}
            onChange={(e) => handleStatusChange(e.target.value as TaskStatus)}
          />
        )}
        {canEdit && teams.length > 0 && (
          <Select
            label="Team"
            value={currentTeamId}
            options={[
              { value: '', label: 'No specific team' },
              ...teams.map((t) => ({ value: t.id, label: t.name })),
            ]}
            onChange={(e) => {
              const nextTeamId = e.target.value || null;
              setTaskTeam(project.id, task.id, nextTeamId);
              const nextTeam = teams.find((t) => t.id === nextTeamId);
              toast.success(nextTeam ? `Assigned to ${nextTeam.name}.` : 'Removed from team.');
            }}
          />
        )}
      </div>

      <div>
        <h3 className="t-over text-text-2 mb-1.5">Description</h3>
        <p className="whitespace-pre-wrap break-words text-body text-text">
          {task.description || 'No description.'}
        </p>
      </div>

      <dl className="grid grid-cols-[100px_1fr] gap-y-2 text-small pt-3 border-t border-border">
        <dt className="text-text-2">Project</dt>
        <dd className="font-semibold min-w-0 truncate">
          <Link to={`/projects/${project.id}`}>{project.name}</Link>
        </dd>
        {!canEdit && currentTeamId && (
          <>
            <dt className="text-text-2">Team</dt>
            <dd className="font-semibold">
              {teams.find((t) => t.id === currentTeamId)?.name ?? 'General'}
            </dd>
          </>
        )}
        <dt className="text-text-2">Deadline</dt>
        <dd className="font-semibold">
          {task.deadline ? formatDateTime(task.deadline) : 'No deadline'}
        </dd>
        <dt className="text-text-2">Created by</dt>
        <dd className="font-semibold break-words">{nameAndTitle(task.creator)}</dd>
        <dt className="text-text-2">Created on</dt>
        <dd className="font-semibold">{formatDateTime(task.createdAt)}</dd>
        {task.completedAt && (
          <>
            <dt className="text-text-2">Completed on</dt>
            <dd className="font-semibold">{formatDateTime(task.completedAt)}</dd>
          </>
        )}
      </dl>

      <TaskAssignees task={task} onChanged={onChanged} />

      <div className="pt-2 border-t border-border">
        <TaskComments taskId={task.id} canComment={canComment(task, user.id, can)} />
      </div>

      {isEditing && (
        <TaskFormModal
          task={task}
          onClose={() => setIsEditing(false)}
          onSaved={() => {
            setIsEditing(false);
            onChanged();
          }}
        />
      )}

      <ConfirmDialog
        isOpen={isConfirmingDelete}
        title="Delete task?"
        description={`"${task.title}" and all its comments will be permanently deleted. This can't be undone.`}
        confirmLabel="Delete task"
        confirmVariant="danger"
        isLoading={isDeleting}
        onConfirm={handleDelete}
        onClose={() => setIsConfirmingDelete(false)}
      />
    </div>
  );
};

const ProjectTaskPanelInner: React.FC<
  Omit<ProjectTaskPanelProps, 'taskId'> & { taskId: string }
> = ({ project, teams, taskId, initialTask, onClose, onProjectChanged }) => {
  const query = useApiQuery<Task>(
    (signal) => getTask(taskId, signal),
    [taskId],
    `project-task:${taskId}`,
  );

  const task = query.data ?? (initialTask && initialTask.id === taskId ? initialTask : undefined);
  const isMissing =
    query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 400);

  return (
    <SidePanel
      isOpen
      onClose={onClose}
      title={task?.title ?? 'Task details'}
      headerActions={
        <Link
          to={`/tasks/${taskId}`}
          className="text-small font-semibold text-text-2 hover:text-text inline-flex items-center gap-1 shrink-0"
          title="Open task in full page"
        >
          <Icon name="open_in_new" size="sm" />
          <span className="hidden sm:inline">Full view</span>
        </Link>
      }
    >
      {isMissing ? (
        <EmptyState
          icon="search"
          title="Task not found"
          description="It may have been deleted, or you may not have access to it."
        />
      ) : task ? (
        <TaskPanelBody
          project={project}
          teams={teams}
          task={task}
          onChanged={() => {
            query.reload();
            onProjectChanged();
          }}
          onOptimistic={(changes) => {
            query.mutate((current) => ({ ...current, ...changes }));
          }}
          onDeleted={() => {
            onProjectChanged();
            onClose();
          }}
        />
      ) : (
        <AsyncState query={query} loadingLabel="Loading task…">
          {(loaded) => (
            <TaskPanelBody
              project={project}
              teams={teams}
              task={loaded}
              onChanged={() => {
                query.reload();
                onProjectChanged();
              }}
              onOptimistic={(changes) => {
                query.mutate((current) => ({ ...current, ...changes }));
              }}
              onDeleted={() => {
                onProjectChanged();
                onClose();
              }}
            />
          )}
        </AsyncState>
      )}
    </SidePanel>
  );
};

export const ProjectTaskPanel: React.FC<ProjectTaskPanelProps> = ({ taskId, ...rest }) => {
  if (!taskId) return null;
  return <ProjectTaskPanelInner key={taskId} taskId={taskId} {...rest} />;
};
