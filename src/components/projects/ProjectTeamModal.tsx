import React, { useState } from 'react';
import { Project, ProjectTeam } from '../../api/types';
import { useToast } from '../../context/ToastContext';
import { personTitle } from '../../lib/people';
import {
  addProjectTeam,
  DEFAULT_TEAM_PRESETS,
  deleteProjectTeam,
  getProjectTeams,
  getTeamIcon,
  updateProjectTeam,
} from '../../lib/projectTeams';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Chip } from '../ui/Chip';
import { Icon } from '../ui/Icon';
import { Input } from '../ui/Input';
import { Modal, ModalBody, ModalFooter } from '../ui/Modal';

interface ProjectTeamModalProps {
  project: Project;
  /** Edits this team. Without it, creates a new team on the project. */
  team?: ProjectTeam;
  onClose: () => void;
  onSaved?: (team: ProjectTeam) => void;
}

export const ProjectTeamModal: React.FC<ProjectTeamModalProps> = ({
  project,
  team,
  onClose,
  onSaved,
}) => {
  const toast = useToast();
  const existingTeams = getProjectTeams(project);
  const existingNames = new Set(existingTeams.map((t) => t.name.toLowerCase()));

  const [name, setName] = useState(team?.name ?? '');
  const [memberIds, setMemberIds] = useState<string[]>(team?.memberIds ?? []);
  const [error, setError] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const availablePresets = DEFAULT_TEAM_PRESETS.filter(
    (preset) => !existingNames.has(preset.toLowerCase()),
  );

  const toggleMember = (userId: string) => {
    setMemberIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError('Give the team a name.');
      return;
    }
    const duplicate = existingTeams.find(
      (t) => t.name.toLowerCase() === clean.toLowerCase() && t.id !== team?.id,
    );
    if (duplicate) {
      setError(`"${duplicate.name}" is already a team on this project.`);
      return;
    }

    if (team) {
      updateProjectTeam(project.id, team.id, { name: clean, memberIds });
      toast.success(`Updated ${clean}.`);
      onSaved?.({ ...team, name: clean, memberIds });
    } else {
      const created = addProjectTeam(project.id, clean, memberIds);
      toast.success(`Added ${created.name} team.`);
      onSaved?.(created);
    }
    onClose();
  };

  const handleDelete = () => {
    if (!team) return;
    deleteProjectTeam(project.id, team.id);
    toast.success(`Deleted ${team.name} team. Its tasks remain in the project.`);
    onClose();
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={team ? `Edit ${team.name}` : 'New project team'}
      description="Organize members and tasks under functional teams like Backend Development, Frontend Development, or Designers."
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} noValidate className="contents">
        <ModalBody>
          {!team && availablePresets.length > 0 && (
            <div>
              <p className="label mb-2">Quick presets</p>
              <div className="flex flex-wrap gap-2">
                {availablePresets.map((preset) => (
                  <Chip
                    key={preset}
                    on={name.trim().toLowerCase() === preset.toLowerCase()}
                    onClick={() => {
                      setName(preset);
                      setError('');
                    }}
                  >
                    <Icon name={getTeamIcon(preset)} size="sm" />
                    {preset}
                  </Chip>
                ))}
              </div>
            </div>
          )}

          <Input
            label="Team name"
            placeholder="e.g. Backend Development"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError('');
            }}
            error={error}
            maxLength={60}
            autoComplete="off"
            data-autofocus
          />

          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="label">Team members</p>
              <span className="text-caption text-text-3">
                {memberIds.length} of {project.members.length} selected
              </span>
            </div>

            {project.members.length === 0 ? (
              <p className="text-small text-text-2">No members on this project yet.</p>
            ) : (
              <ul className="divide-y divide-border border border-border rounded-md max-h-60 overflow-y-auto">
                {project.members.map((member) => {
                  const checked = memberIds.includes(member.id);
                  const subtitle = personTitle(member);
                  return (
                    <li
                      key={member.id}
                      className="flex items-center gap-3 px-3 py-2.5 hover:bg-surface-2"
                    >
                      <Checkbox
                        label=""
                        aria-label={`Assign ${member.name} to team`}
                        checked={checked}
                        onChange={() => toggleMember(member.id)}
                      />
                      <Avatar name={member.name} id={member.id} avatar={member.avatar} size="sm" />
                      <div className="min-w-0 grow">
                        <p className="text-body font-medium truncate">{member.name}</p>
                        {subtitle && (
                          <p className="text-caption text-text-2 truncate">{subtitle}</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {team && confirmingDelete && (
            <div className="banner banner-danger items-center justify-between">
              <span className="text-small">
                Delete <b>{team.name}</b>? Tasks stay in the project under General tasks.
              </span>
              <div className="flex gap-2 shrink-0">
                <Button size="sm" variant="secondary" onClick={() => setConfirmingDelete(false)}>
                  Keep
                </Button>
                <Button size="sm" variant="danger" onClick={handleDelete}>
                  Confirm delete
                </Button>
              </div>
            </div>
          )}
        </ModalBody>

        <ModalFooter className={team ? 'justify-between' : undefined}>
          {team && !confirmingDelete ? (
            <Button
              variant="danger-ghost"
              icon="delete"
              onClick={() => setConfirmingDelete(true)}
            >
              Delete team
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{team ? 'Save team' : 'Add team'}</Button>
          </div>
        </ModalFooter>
      </form>
    </Modal>
  );
};
