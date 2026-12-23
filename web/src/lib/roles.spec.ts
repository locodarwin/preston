import { describe, expect, it } from 'vitest';
import {
	assignableRoles,
	canInvite,
	canOrganize,
	canPublishThemes,
	canRemove,
	canShare,
	invitableRoles,
	isAtLeast,
	roleInSubnotebook
} from './roles';

// Mirrors server/internal/authz/authz_test.go.
describe('roles', () => {
	it('lets admins and owners invite', () => {
		expect([
			canInvite('owner'),
			canInvite('admin'),
			canInvite('member'),
			canInvite('guest')
		]).toEqual([true, true, false, false]);
	});

	it('lets admins and owners publish the notebook themes', () => {
		expect(['owner', 'admin', 'member', 'guest'].map((r) => canPublishThemes(r as never))).toEqual([
			true,
			true,
			false,
			false
		]);
	});

	it('lets admins and owners share subnotebooks with guests', () => {
		expect([canShare('owner'), canShare('admin'), canShare('member'), canShare('guest')]).toEqual([
			true,
			true,
			false,
			false
		]);
	});

	it('lets members and above make subnotebooks', () => {
		expect([
			canOrganize('owner'),
			canOrganize('admin'),
			canOrganize('member'),
			canOrganize('guest')
		]).toEqual([true, true, true, false]);
	});

	it('keeps owner invites to owners', () => {
		expect(invitableRoles('owner')).toContain('owner');
		expect(invitableRoles('admin')).not.toContain('owner');
		expect(invitableRoles('member')).toEqual([]);
	});

	it('lets admins manage members and guests only', () => {
		expect(assignableRoles('admin', 'member')).toEqual(['admin', 'member', 'guest']);
		expect(assignableRoles('admin', 'admin')).toEqual([]);
		expect(assignableRoles('admin', 'owner')).toEqual([]);
		expect(assignableRoles('member', 'guest')).toEqual([]);
		expect(canRemove('admin', 'guest')).toBe(true);
		expect(canRemove('admin', 'admin')).toBe(false);
		expect(canRemove('owner', 'owner')).toBe(true);
	});
});

// Mirrors server/internal/authz/subnotebook_test.go.
describe('roles in a subnotebook', () => {
	const open = { ownerId: 'olive', private: false };
	const hidden = { ownerId: 'olive', private: true };
	const who = (
		user: string,
		notebook: 'owner' | 'admin' | 'member' | 'guest',
		given: 'reader' | 'commenter' | 'editor' | 'owner' | null = null
	) => ({ user, notebook, given });

	it('come from the notebook in an open one, and the highest counts', () => {
		expect(roleInSubnotebook(open, who('ada', 'member'))).toBe('editor');
		expect(roleInSubnotebook(open, who('ada', 'admin'))).toBe('owner');
		expect(roleInSubnotebook(open, who('ada', 'member', 'reader'))).toBe('editor');
		expect(roleInSubnotebook(open, who('ada', 'guest'))).toBeNull();
		expect(roleInSubnotebook(open, who('ada', 'guest', 'commenter'))).toBe('commenter');
	});

	it('are only what was given in a private one', () => {
		expect(roleInSubnotebook(hidden, who('ada', 'owner'))).toBeNull();
		expect(roleInSubnotebook(hidden, who('ada', 'member', 'reader'))).toBe('reader');
		expect(roleInSubnotebook(hidden, who('olive', 'member'))).toBe('owner');
	});

	it('are in order', () => {
		expect(isAtLeast('commenter', 'reader')).toBe(true);
		expect(isAtLeast('commenter', 'editor')).toBe(false);
		expect(isAtLeast(null, 'reader')).toBe(false);
	});
});
