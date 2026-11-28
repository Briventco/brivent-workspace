import React, { useState } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import { listAllProjects } from '../../api/projects';
import { createTask, TaskChanges, updateTask } from '../../api/tasks';
import { PersonRef, PRIORITY_LABELS, Task, TASK_PRIORITIES, TaskPriority } from '../../api/types';
import { useSession } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useApiQuery } from '../../lib/useApiQuery';
import { syncUsersToProjectChannel } from '../../lib/projectChannels';
import {
  getProjectTeamConfig,
  getTaskTeamId,
  setTaskTeam,
  useProjectTeamsVersion,
} from '../../lib/projectTeams';
import { canEditDetails, fromDeadlineInput, toDeadlineInput } from '../../lib/tasks';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal, ModalBody, ModalFooter } from '../ui/Modal';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { MultiAssigneePicker } from './MultiAssigneePicker';

interface TaskFormModalProps {
  /** Edits this task. Without it, the form creates a new one. */
  task?: Task;
  /** Starting text for a new task, such as one made from a check-in blocker. */
  prefill?: { title?: string; description?: string; projectId?: string; teamId?: string };
  onClose: () => void;
  onSaved: (task: Task) => void;
}

const PRIORITY_OPTIONS = TASK_PRIORITIES.map((value) => ({
  value,
  label: PRIORITY_LABELS[value],
}));

export const TaskFormModal: React.FC<TaskFormModalProps> = ({
  task,
  prefill,
  onClose,
  onSaved,
}) => {
  const { user, can } = useSession();
  const toast = useToast();

  const [title, setTitle] = useState(task?.title ?? prefill?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? prefill?.description ?? '');
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'MEDIUM');
  const [deadline, setDeadline] = useState(toDeadlineInput(task?.deadline ?? null));
  const [assignees, setAssignees] = useState<PersonRef[]>(task?.assignees ?? []);
  const [projectId, setProjectId] = useState(task?.projectId ?? prefill?.projectId ?? '');
  const [teamId, setTeamId] = useState<string>(
    () =>
      (task ? getTaskTeamId(task.projectId, task) : prefill?.teamId) ?? '',
  );
  useProjectTeamsVersion();

  const [errors, setErrors] = useState<{
    title?: string;
    assignee?: string;
    deadline?: string;
    project?: string;
  }>({});
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pickerRefresh, setPickerRefresh] = useState(0);

  // The backend refuses the whole save if any field isn't allowed, so only show what is.
  const canEdit = !task || canEditDetails(task, user.id, can);
  const canAssign =
    can('assignTask') && can('viewDirectory');

  const projects = useApiQuery((signal) => listAllProjects(signal), []);
  const selectedProject = (projects.data ?? []).find((project) => project.id === projectId);
  const projectTeams = selectedProject
    ? getProjectTeamConfig(selectedProject.id, selectedProject.teams).teams
    : [];
  const selectedTeam = projectTeams.find((t) => t.id === teamId) ?? null;

  const projectOptions = [
    { value: '', label: 'No project' },
    ...(projects.data ?? [])
      // A finished project takes no new work, but a task already in one keeps showing it.
      .filter((project) => project.status !== 'COMPLETED' || project.id === task?.projectId)
      .map((project) => ({ value: project.id, label: project.name })),
  ];

  const handleAssignTeamMembers = () => {
    if (!selectedProject || !selectedTeam) return;
    const teamMembers = selectedProject.members.filter((m) =>
      selectedTeam.memberIds.includes(m.id),
    );
    if (teamMembers.length === 0) return;
    const existingIds = new Set(assignees.map((a) => a.id));
    const toAdd = teamMembers.filter((m) => !existingIds.has(m.id));
    if (toAdd.length > 0) {
      setAssignees([...assignees, ...toAdd]);
      setErrors((current) => ({ ...current, assignee: undefined }));
    }
  };

  const save = (): Promise<Task | null> => {
    if (!task) {
      return createTask({
        title: title.trim(),
        description: description.trim(),
        priority,
        ...(deadline && { deadline: fromDeadlineInput(deadline) }),
        ...(canAssign && assignees.length > 0 && { assigneeIds: assignees.map(({ id }) => id) }),
        ...(projectId && { projectId }),
      });
    }

    const changes: TaskChanges = {};
    if (canEdit) {
      if (title.trim() !== task.title) changes.title = title.trim();
      if (description.trim() !== task.description) changes.description = description.trim();
      if (priority !== task.priority) changes.priority = priority;
      if (deadline !== toDeadlineInput(task.deadline)) {
        changes.deadline = deadline ? fromDeadlineInput(deadline) : null;
      }
      if (projectId !== (task.projectId ?? '')) changes.projectId = projectId || null;
    }
    // PATCH, not PUT, so one bad field fails the whole save rather than half of it.
    const before = new Set(task.assignees.map(({ id }) => id));
    if (
      canAssign &&
      (assignees.length !== before.size || assignees.some(({ id }) => !before.has(id)))
    ) {
      changes.assigneeIds = assignees.map(({ id }) => id);
    }
    const previousTeamId = getTaskTeamId(task.projectId, task) ?? '';
    const teamChanged = teamId !== previousTeamId;
    if (Object.keys(changes).length > 0) {
      return updateTask(task.id, changes);
    }
    if (teamChanged && task.projectId) {
      setTaskTeam(task.projectId, task.id, teamId || null);
      return Promise.resolve({ ...task, teamId: teamId || null });
    }
    return Promise.resolve(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const nextErrors = {
      title: canEdit && !title.trim() ? 'Give the task a short title.' : undefined,
      deadline:
        !task && deadline && fromDeadlineInput(deadline) < new Date().toISOString()
          ? 'That date has passed. Pick today or later.'
          : undefined,
    };
    setErrors(nextErrors);
    if (nextErrors.title || nextErrors.deadline) return;

    setIsSubmitting(true);
    try {
      const saved = await save();
      if (saved) {
        if (task?.projectId && task.projectId !== saved.projectId) {
          setTaskTeam(task.projectId, saved.id, null);
        }
        if (saved.projectId) {
          setTaskTeam(saved.projectId, saved.id, teamId || null);
          const previousIds = new Set(task?.assignees.map((a) => a.id) ?? []);
          const projectChanged = task && task.projectId !== saved.projectId;
          const addedAssigneeIds = saved.assignees
            .map((a) => a.id)
            .filter((id) => !task || projectChanged || !previousIds.has(id));
          if (addedAssigneeIds.length > 0) {
            void syncUsersToProjectChannel({
              projectId: saved.projectId,
              projectName: saved.project?.name,
              project: selectedProject,
              userIds: addedAssigneeIds,
              currentUserId: user.id,
              canCreateChannel: can('createChannel'),
            }).catch(() => null);
          }
        }
        toast.success(task ? 'Task updated.' : 'Task created.');
        onSaved(saved);
      } else {
        onClose();
      }
    } catch (error) {
      setIsSubmitting(false);
      if (error instanceof ApiError && error.code === 'PROJECT_NOT_FOUND') {
        setErrors({ project: error.message });
      } else if (error instanceof ApiError && error.code.startsWith('ASSIGNEE_')) {
        setErrors({ assignee: error.message });
        setPickerRefresh((n) => n + 1);
      } else if (error instanceof ApiError && error.fieldErrors.title) {
        setErrors({ title: error.fieldErrors.title });
      } else if (error instanceof ApiError && error.fieldErrors.deadline) {
        setErrors({ deadline: error.fieldErrors.deadline });
      } else {
        setFormError(errorMessage(error));
      }
    }
  };

  return (
    <Modal
      isOpen
      onClose={isSubmitting ? () => {} : onClose}
      title={task ? 'Edit task' : 'New task'}
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} noValidate className="contents">
        <ModalBody>
          {formError && <Banner>{formError}</Banner>}

          {canEdit && (
            <>
              <Input
                label="Title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                error={errors.title}
                maxLength={200}
                autoComplete="off"
                data-autofocus
              />
              <Textarea
                label="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={10000}
                rows={4}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label="Priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TaskPriority)}
                  options={PRIORITY_OPTIONS}
                />
                <Input
                  label="Deadline"
                  type="datetime-local"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  error={errors.deadline}
                />
              </div>
            </>
          )}

          {canEdit && projectOptions.length > 1 && (
            <Select
              label="Project"
              optional
              value={projectId}
              options={projectOptions}
              onChange={(e) => {
                setProjectId(e.target.value);
                setTeamId('');
              }}
              error={errors.project}
            />
          )}

          {canEdit && projectId && projectTeams.length > 0 && (
            <div className="space-y-2">
              <Select
                label="Team"
                optional
                value={teamId}
                options={[
                  { value: '', label: 'No specific team' },
                  ...projectTeams.map((t) => ({ value: t.id, label: t.name })),
                ]}
                onChange={(e) => setTeamId(e.target.value)}
              />
              {canAssign && selectedTeam && selectedTeam.memberIds.length > 0 && (
                <div className="flex items-center justify-between gap-2 text-small text-text-2">
                  <span>
                    {selectedTeam.memberIds.length}{' '}
                    {selectedTeam.memberIds.length === 1 ? 'member' : 'members'} in{' '}
                    {selectedTeam.name}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="group"
                    onClick={handleAssignTeamMembers}
                  >
                    Assign {selectedTeam.name}
                  </Button>
                </div>
              )}
            </div>
          )}

          {canAssign && (
            <MultiAssigneePicker
              value={assignees}
              onChange={(people) => {
                setAssignees(people);
                setErrors((current) => ({ ...current, assignee: undefined }));
              }}
              error={errors.assignee}
              refreshKey={pickerRefresh}
            />
          )}

        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isSubmitting}>
            {task ? 'Save changes' : 'Create task'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
};
