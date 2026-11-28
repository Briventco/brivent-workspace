import React, { useState } from 'react';
import { Icon } from '../components/ui/Icon';
import { ApiError, errorMessage } from '../api/client';
import { deleteTask, getTask, updateTaskStatus } from '../api/tasks';
import { STATUS_LABELS, Task, TASK_STATUSES, TaskStatus } from '../api/types';
import { TaskAssignees } from '../components/tasks/TaskAssignees';
import { TaskComments } from '../components/tasks/TaskComments';
import { TaskFormModal } from '../components/tasks/TaskFormModal';
import { AsyncState } from '../components/ui/AsyncState';
import { PriorityBadge, StatusBadge } from '../components/ui/badges';
import { Button } from '../components/ui/Button';
import { Card, CardBody } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { Select } from '../components/ui/Select';
import { useSession } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { nameAndTitle } from '../lib/people';
import {
  getProjectTeamConfig,
  getTaskTeam,
  getTaskTeamId,
  setTaskTeam,
  useProjectTeamsVersion,
} from '../lib/projectTeams';
import { Link, navigate } from '../lib/router';
import { canChangeStatus, canEditDetails, formatDateTime, canComment } from '../lib/tasks';
import { useDetailTitle } from '../lib/pageTitle';
import { useApiQuery } from '../lib/useApiQuery';

const STATUS_OPTIONS = TASK_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] }));

const BackLink: React.FC = () => (
  <Link
    to="/tasks"
    className="inline-flex items-center gap-1.5 mb-4 font-semibold rounded"
  >
    <Icon name="arrow_back" size="sm" />
    My Tasks
  </Link>
);

const TaskDetails: React.FC<{
  task: Task;
  onChanged: () => void;
  /** Shows a change before the server confirms it. */
  onOptimistic: (changes: Partial<Task>) => void;
}> = ({ task, onChanged, onOptimistic }) => {
  const { user, can } = useSession();
  const toast = useToast();

  const [isEditing, setIsEditing] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isChangingStatus, setIsChangingStatus] = useState(false);
  useProjectTeamsVersion();

  const canEdit =
    canEditDetails(task, user.id, can) || can('assignTask');
  const projectTeams = task.projectId ? getProjectTeamConfig(task.projectId).teams : [];
  const currentTeamId = getTaskTeamId(task.projectId, task) ?? '';
  const currentTeam = getTaskTeam(task);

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
      navigate('/tasks', { replace: true });
    } catch (error) {
      toast.error(errorMessage(error));
      setIsDeleting(false);
      setIsConfirmingDelete(false);
    }
  };

  const facts = [
    ...(task.project
      ? [
          {
            label: 'Project',
            value: <Link to={`/projects/${task.project.id}`}>{task.project.name}</Link>,
          },
        ]
      : []),
    ...(currentTeam && !canEdit
      ? [{ label: 'Team', value: currentTeam.name }]
      : []),
    { label: 'Deadline', value: task.deadline ? formatDateTime(task.deadline) : 'No deadline' },
    { label: 'Created by', value: nameAndTitle(task.creator) },
    { label: 'Created on', value: formatDateTime(task.createdAt) },
    ...(task.completedAt ? [{ label: 'Completed on', value: formatDateTime(task.completedAt) }] : []),
  ];

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="t-h1 break-words">
            {task.title}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusBadge status={task.status} />
            <PriorityBadge priority={task.priority} />
            {task.isOverdue && (
              <span className="overdue">
                <Icon name="schedule" size="sm" />
                Overdue
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {canEdit && (
            <Button variant="secondary" icon="edit" onClick={() => setIsEditing(true)}>
              Edit
            </Button>
          )}
          {can('deleteTask') && (
            <Button variant="danger-ghost" onClick={() => setIsConfirmingDelete(true)}>
              Delete
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3 items-start">
        <Card className="lg:col-span-2">
          <CardBody>
            <h2 className="t-h2 mb-2">Description</h2>
            <p className="whitespace-pre-wrap break-words">
              {task.description || 'No description.'}
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            {canChangeStatus(task, user.id, can) && (
              <div className="mb-5">
                <Select
                  label="Status"
                  value={task.status}
                  options={STATUS_OPTIONS}
                  disabled={isChangingStatus}
                  onChange={(e) => handleStatusChange(e.target.value as TaskStatus)}
                />
              </div>
            )}
            {canEdit && task.projectId && projectTeams.length > 0 && (
              <div className="mb-5">
                <Select
                  label="Team"
                  value={currentTeamId}
                  options={[
                    { value: '', label: 'No specific team' },
                    ...projectTeams.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                  onChange={(e) => {
                    const nextTeamId = e.target.value || null;
                    setTaskTeam(task.projectId!, task.id, nextTeamId);
                    const nextTeam = projectTeams.find((t) => t.id === nextTeamId);
                    toast.success(
                      nextTeam ? `Assigned to ${nextTeam.name}.` : 'Removed from team.',
                    );
                  }}
                />
              </div>
            )}
            <dl className="space-y-3">
              {facts.map(({ label, value }) => (
                // Label above value: this column is narrow, and a long name beside its label
                // would wrap into a tall right-aligned block.
                <div key={label}>
                  <dt className="text-small text-text-2">{label}</dt>
                  <dd className="font-semibold break-words min-w-0">{value}</dd>
                </div>
              ))}
            </dl>
            <TaskAssignees task={task} onChanged={onChanged} />
          </CardBody>
        </Card>
      </div>

      <TaskComments taskId={task.id} canComment={canComment(task, user.id, can)} />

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
    </>
  );
};

export const TaskDetailView: React.FC<{ taskId: string }> = ({ taskId }) => {
  const query = useApiQuery<Task>((signal) => getTask(taskId, signal), [taskId], 'task');
  const { error } = query;
  useDetailTitle(query.data?.title);

  // The API answers 404 for tasks you can't see, and 400 for an id that isn't one at all.
  const isMissing = error instanceof ApiError && (error.status === 404 || error.status === 400);

  return (
    <>
      <BackLink />
      {isMissing ? (
        <EmptyState
          icon="search"
          title="Task not found"
          description="It may have been deleted, or you may not have access to it."
        />
      ) : (
        <AsyncState query={query} loadingLabel="Loading task…">
          {(task) => (
            <TaskDetails
              task={task}
              onChanged={query.reload}
              onOptimistic={(changes) => query.mutate((current) => ({ ...current, ...changes }))}
            />
          )}
        </AsyncState>
      )}
    </>
  );
};
