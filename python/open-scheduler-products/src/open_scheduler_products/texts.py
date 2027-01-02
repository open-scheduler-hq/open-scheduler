"""The plugin's texts (M10 spec §9), English and German (formal): its error codes' messages and its permissions'
names, as the app shows them."""

from typing import Final

__all__ = ["MESSAGES"]

MESSAGES: Final[dict[str, dict[str, str]]] = {
    "en": {
        "products.plugin.name": "Products",
        "products.plugin.about": (
            "Leave, Equipment & rooms, Resource planning and Gantt plans, with the people and locations they share."
        ),
        "products.people_not_ready": "People isn’t set up yet: enter the company’s country and time zone first.",
        "products.location.name": "Location",
        "products.location_unknown": "There’s no such location.",
        "products.location_in_use": "People work at this location: move them to another one first.",
        "products.location_last": "The organization needs at least one location.",
        "products.unknown_account": "There’s no such account in this organization.",
        "products.account_linked": "This account is already linked to another person.",
        "products.not_a_person": "This isn’t a person in People.",
        "products.person_type_kept": "People’s person type can’t be deleted.",
        "products.person_type_people": "People’s person type always holds people: that can’t be turned off.",
        "products.equipment_no_people": "Equipment & rooms books items, never people.",
        "products.person_field_kept": "This field is one of People’s own: it can’t be removed or given another type.",
        "products.leave_not_active": "Leave management isn’t added to this organization.",
        "products.leave_last_counted_type": "At least one leave type has to count against the vacation allowance.",
        "products.leave_allowance_unused": "No leave type would count against “{name}” any more: it would be deleted.",
        "products.leave_allowance_name_taken": "An allowance named “{name}” exists already. Choose another name.",
        "products.leave_counts_changed": (
            "Something changed in the meantime, and this change does something else now. Look at it again before "
            "saving."
        ),
        "products.leave_year_carried": (
            "The leave year can’t be moved: days have already been carried over for “{name}”, and they belong to the "
            "leave year as it is. To move it anyway, turn the carry-over of “{name}” off, ask an admin to delete the "
            "days carried over (under Advanced), then change the first month."
        ),
        "products.not_a_leave_type": "There’s no such leave type.",
        "products.not_a_leave_quota": "There’s no such allowance.",
        "products.not_a_location": "There’s no such location.",
        "products.permission.people_manage": "Manage people",
        "products.permission.people_manage.hint": "Adds, changes and removes people, and sees their private details.",
        "products.permission.people_manage_planning": "Edit teams, job roles and skills",
        "products.permission.people_manage_planning.hint": (
            "Chooses them for each person, but not what there is to choose from; and Resource planning’s open roles."
        ),
        "products.permission.location_manage": "Manage locations",
        "products.permission.location_manage.hint": (
            "Adds, changes and deletes locations, with their public holidays, time zone and working week."
        ),
        "products.permission.people_invite": "Invite people",
        "products.permission.people_invite.hint": "Invites the people in People to sign in.",
        "products.permission.directory_search": "Search the directory",
        "products.permission.directory_search.hint": (
            "Finds every member and group of the organization, to choose them in a form."
        ),
        "products.leave.name": "Leave",
        "products.leave.description": (
            "Leave requests approved by the manager, then HR; allowances per location with carry-over and "
            "pro-rating; sick leave colleagues see only as away."
        ),
        "products.leave.q.year_start_month": "First month of the leave year",
        "products.leave.q.year_start_month.help": "January: the leave year is the calendar year.",
        "products.leave.q.days": "Vacation days a year",
        "products.leave.q.days.help": (
            "For a full-time employee. Each location can have its own later, and each person their own."
        ),
        "products.leave.q.leave_types": "Leave types",
        "products.leave.q.leave_types.help": (
            "Keep a name to keep its settings; change it to rename it; add names for more types. Each can be "
            "changed in Settings."
        ),
        "products.leave.q.max_away": "Most of a team away at once",
        "products.leave.q.max_away.help": "More gives a warning; it doesn’t refuse the request.",
        "products.leave.role.employee": "Employee",
        "products.leave.role.hr": "HR",
        "products.leave.page.home": "My leave",
        "products.leave.page.calendar": "Team calendar",
        "products.leave.page.approvals": "Approvals",
        "products.leave.page.reports": "Reports",
        "products.leave.page.settings": "Settings",
        "products.leave.notice.requested.title": "{resource} asked for {type}",
        "products.leave_waiting.name": "A leave request is still waiting for you",
        "products.leave_waiting.title": "A {type} request from {person} is still waiting for you",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        # Whose leave: the person (`{resource}`); who asked for it, or approves it, may be someone else (spec §5.4).
        "products.leave.notice.stage_approved.title": (
            "{actor} approved the first stage of a {type} request for {resource}"
        ),
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} for {resource} approved",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} for {resource} declined",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} for {resource} withdrawn",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        # A line is left out when its value is empty: shown only when the action came with a comment (spec §5.4).
        "products.leave.notice.requested.line.2": "Comment: {comment}",
        "products.leave.notice.stage_approved.line.2": "Waiting for: {stage}",
        "products.leave.notice.stage_approved.line.3": "Comment: {comment}",
        "products.leave.notice.approved.line.2": "Comment: {comment}",
        "products.leave.notice.declined.line.2": "Comment: {comment}",
        "products.leave.notice.withdrawn.line.2": "Comment: {comment}",
        # What a title says for a name it lacks (the core's `<key>.missing.<name>`): the person or item deleted, or a
        # reader who no longer sees it. German declines them ("für jemanden", "von jemandem").
        "products.leave.notice.missing.type": "leave",
        "products.leave.notice.missing.resource": "someone",
        "products.leave.notice.requested.missing.resource": "someone",
        "products.leave_waiting.missing.type": "leave",
        "products.leave_waiting.missing.person": "someone",
        "products.equipment.notice.missing.type": "equipment",
        "products.equipment.notice.missing.resource": "an item",
        "products.equipment_return_due.missing.resource": "an item",
        "products.qualification_expiring.missing.item": "an item",
        "products.planning.notice.missing.type": "a project",
        "products.planning.notice.missing.resource": "someone",
        "products.permission.catalogue_manage": "Manage the equipment catalogue",
        "products.permission.catalogue_manage.hint": (
            "Adds, changes and deletes the items and categories of Equipment & rooms."
        ),
        "products.permission.equipment_out_of_service": "Take items out of service",
        "products.permission.equipment_out_of_service.hint": (
            "Blocks an item for a repair, for instance, also where it is booked."
        ),
        "products.equipment_not_active": "Equipment & rooms isn’t added to this organization.",
        "products.not_a_category": "There’s no such category.",
        "products.not_an_item": "There’s no such item.",
        "products.category_in_use": "This category still has items or bookings: move or delete them first.",
        "products.category_name_taken": "The name “{name}” is in use already. Choose another name.",
        "products.field_kept": (
            "The picture and the Responsible field belong to every category: they can’t be removed or given another "
            "type."
        ),
        "products.rules_full": (
            "This category holds the most booking rules it can ({max}): give items the same limits as others, or "
            "remove some."
        ),
        "products.rule_in_advanced": (
            "A warning about {kind, select, notice {how far ahead} other {how long}} bookings may be is set for this "
            "item in Advanced: change it there."
        ),
        "products.group_not_empty": (
            "{entries, plural, one {One entry is still in this group} other {# entries are still in this group}}: "
            "move or remove them first."
        ),
        "products.category_kept": (
            "This belongs to a category of Equipment & rooms: delete the category in the catalogue instead."
        ),
        "products.qualified.name": "Qualified people only",
        "products.desk_only.name": "Planned by the desk only",
        "products.not_qualified": (
            "This needs a qualification that the person doesn’t have. Ask the people who look after the equipment."
        ),
        "products.qualification_expired": "The qualification for this doesn’t last until the end of the booking.",
        "products.qualification_exists": "This person already has this qualification: change its end instead.",
        "products.not_a_qualification": "There’s no such qualification.",
        "products.maintenance_by_desk": "Maintenance is planned by the desk: take the item out of service instead.",
        "products.maintenance_gone": (
            "Maintenance was deleted from Equipment & rooms, so nothing can be taken out of service. Ask the "
            "organization’s administrators."
        ),
        "products.already_out_of_service": (
            "{left, plural, =0 {This is already out of service in that time.} one {Only one piece is still in "
            "service in that time.} other {Only # pieces are still in service in that time.}}"
        ),
        "products.outage_over": "This is back in service already.",
        "products.not_back_yet": "It isn't back yet from an earlier loan.",
        "products.out_of_service_then": "{resource_name} is out of service then.",
        "products.not_an_outage": "Nothing is out of service by this id.",
        "products.equipment_return_due.name": "Something you borrowed is due back",
        "products.equipment_return_due.title": "{resource} is due back",
        "products.equipment_return_due.line.1": "Please return it by {end}.",
        "products.qualification_expiring.name": "A qualification of yours ends soon",
        "products.qualification_expiring.title": "Your qualification for {item} ends soon",
        "products.qualification_expiring.line.1": "Valid until {until}",
        "products.qualifications_expiring.name": "Qualifications end soon (for equipment admins)",
        "products.qualifications_expiring.title": "Qualifications ending soon: {count}",
        "products.qualifications_expiring.line.1": "The first ends on {until}",
        "products.equipment.name": "Equipment & rooms",
        "products.equipment.description": (
            "Instruments, loan items and meeting rooms: booked by who is qualified, approved by the person "
            "responsible, checked out and returned at the desk."
        ),
        "products.equipment.q.sites": "Sites",
        "products.equipment.q.sites.help": (
            "Buildings or places your items are at. Rooms and labs can be added within them later."
        ),
        "products.equipment.q.opening": "Opens at",
        "products.equipment.q.opening.help": "Monday to Friday. A category or an item can have its own hours later.",
        "products.equipment.q.closing": "Closes at",
        "products.equipment.q.closing.help": "Bookings start and end while it’s open.",
        "products.equipment.q.categories": "Categories",
        "products.equipment.q.categories.help": (
            "Keep a name to keep its rules: instruments need approval, loan items are lent at the desk, meeting "
            "rooms are booked in 15-minute steps. A name you add starts like loan items."
        ),
        "products.equipment.role.borrower": "Borrower",
        "products.equipment.role.desk": "Desk staff",
        "products.equipment.role.admin": "Equipment admin",
        "products.equipment.page.home": "Find & book",
        "products.equipment.page.calendar": "Rooms",
        "products.equipment.page.bookings": "My bookings",
        "products.equipment.page.desk": "Today at the desk",
        "products.equipment.page.all": "All bookings",
        "products.equipment.page.catalogue": "Catalogue",
        "products.equipment.page.qualifications": "Qualifications",
        "products.equipment.page.reports": "Reports",
        "products.equipment.page.settings": "Settings",
        # Which item (`{resource}`): an approver may look after many, a borrower have booked several (spec §6.4).
        "products.equipment.notice.requested.title": "A request to book is waiting for you: {resource} ({type})",
        "products.equipment.notice.booked_for_you.title": "Booked for you: {resource} ({type})",
        "products.equipment.notice.approved.title": "Booking approved: {resource} ({type})",
        "products.equipment.notice.declined.title": "Booking declined: {resource} ({type})",
        "products.equipment.notice.overdue.title": "Overdue: {resource} was due back {end}",
        "products.equipment.notice.requested.line.1": "{start} – {end}",
        "products.equipment.notice.booked_for_you.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.1": "{start} – {end}",
        "products.equipment.notice.declined.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.2": "Comment: {comment}",
        "products.equipment.notice.declined.line.2": "Comment: {comment}",
        "products.equipment.notice.overdue.line.1": (
            "If you have it, please bring it back or ask the desk for more time."
        ),
        # Booking links without a login (M10 spec §6.5)
        "products.link_gone": "This booking link isn’t in use.",
        "products.link_exists": "There’s a booking link for this already.",
        "products.links_full": "The organization has {max, number} booking links, as many as it may have.",
        "products.link_qualified": (
            "Only qualified people can book this, and a visitor has no qualification: it can’t have a booking link."
        ),
        "products.not_a_link": "There’s no such booking link.",
        "products.visitors_unsupported": "This server takes no bookings from visitors.",
        "products.not_a_visit": "Nothing is kept of a visitor for this booking.",
        "products.visit_gone": "There’s no booking at this address.",
        "products.visit_taken": "It isn’t free at that time.",
        "products.visit_refused": "It can’t be booked at that time.",
        "products.visit_not_bookable": "It can’t be booked at that time.",
        "products.link_last_day": "Bookings through this link end on {last_day}.",
        "products.visit_too_many": "Too many requests at the moment. Try again later.",
        "products.visit_ahead": "You have {max, number} bookings ahead, as many as you may have.",
        "products.visit_out": "The item was handed out and isn’t back yet. Return it first.",
        "products.visit_over": "The booking is over, or was cancelled or declined already.",
        "products.visitor.open": "Open my booking",
        "products.visitor.confirm.title": "Confirm your booking request: {item}",
        "products.visitor.confirm.line.1": "{start} – {end}",
        "products.visitor.confirm.line.2": (
            "Someone asked {organization} for this booking and gave your email address. Nothing is booked until you "
            "confirm it, within 24 hours."
        ),
        "products.visitor.confirm.line.3": "If it wasn’t you, do nothing: your address is deleted.",
        "products.visitor.confirm.action": "Look at it and confirm",
        "products.visitor.approved.title": "Booking approved: {item}",
        "products.visitor.approved.line.1": "{start} – {end}",
        "products.visitor.approved.line.2": "At: {organization}",
        "products.visitor.approved.line.3": "Comment: {comment}",
        "products.visitor.declined.title": "Booking declined: {item}",
        "products.visitor.declined.line.1": "{start} – {end}",
        "products.visitor.declined.line.2": "At: {organization}",
        "products.visitor.declined.line.3": "Comment: {comment}",
        "products.visitor.cancelled.title": "Booking cancelled: {item}",
        "products.visitor.cancelled.line.1": "{start} – {end}",
        "products.visitor.cancelled.line.2": "At: {organization}",
        "products.visitor.cancelled.line.3": "Comment: {comment}",
        "products.visitor.updated.title": "Booking changed: {item}",
        "products.visitor.updated.line.1": "Now: {start} – {end}",
        "products.visitor.updated.line.2": "At: {organization}",
        "products.visitor.overdue.title": "Overdue: {item} was due back {end}",
        "products.visitor.overdue.line.1": "Please bring it back to {organization}, or ask there for more time.",
        # Resource planning (M10 spec §7)
        "products.planning.name": "Resource planning",
        "products.planning.description": (
            "Who works on which project, and how much: people and open roles by team, allocations in hours a day, "
            "budgets, and who is over capacity."
        ),
        "products.planning.q.teams": "Teams",
        "products.planning.q.teams.help": "The plan shows people by team. You can add teams later.",
        "products.planning.q.first_project": "First project",
        "products.planning.q.first_project.help": "Optional: add more projects later.",
        "products.planning.role.member": "Team member",
        "products.planning.role.planner": "Planner",
        "products.planning.page.home": "Schedule",
        "products.planning.page.mine": "My schedule",
        "products.planning.page.projects": "Projects",
        "products.planning.page.reports": "Reports",
        "products.planning.page.settings": "Settings",
        "products.planning.notice.booking.booked_for_you.title": "You’re planned on {type}",
        # A change or removal reaches who made the allocation too: whose it is (`{resource}`), not "your".
        "products.planning.notice.booking.changed.title": "{resource}’s allocation on {type} changed",
        "products.planning.notice.booking.deleted.title": "{resource}’s allocation on {type} was removed",
        "products.planning.notice.series.booked_for_you.title": "You’re planned on {type}, repeating",
        "products.planning.notice.series.changed.title": "{resource}’s repeating allocation on {type} changed",
        "products.planning.notice.series.deleted.title": "{resource}’s repeating allocation on {type} was removed",
        "products.planning.notice.booking.booked_for_you.line.1": "{start} – {end}",
        "products.planning.notice.booking.changed.line.1": "{start} – {end}",
        "products.planning.notice.booking.deleted.line.1": "{start} – {end}",
        "products.planning.notice.series.booked_for_you.line.1": "First {start} – {end}",
        "products.planning.notice.series.changed.line.1": "First {start} – {end}",
        "products.planning.notice.series.deleted.line.1": "First {start} – {end}",
        "products.planning_missing": (
            "Resource planning isn’t set up here, or its project template was deleted. Ask the organization’s "
            "administrators to add Resource planning again."
        ),
        "products.not_a_client": "There’s no such client.",
        "products.client_name_taken": "A client named “{name}” exists already. Choose another name.",
        "products.not_a_project": "There’s no such project.",
        "products.project_name_taken": "A project named “{name}” exists already. Choose another name.",
        "products.not_a_role": "There’s no such open role.",
        "products.role_in_use": (
            "{allocations, plural, one {This open role still has an allocation to come} other {This open role still "
            "has # allocations to come}}. Give them to a person first, or remove them."
        ),
        # Swap in a person (M10 spec §7.1)
        "products.swap_stale": (
            "An allocation of this open role changed in the meantime, so nothing was moved. Look again and swap once "
            "more."
        ),
        # Gantt plans (M12 spec §4.1, §5.2)
        "products.gantt.name": "Gantt plans",
        "products.gantt.description": (
            "Project plans with tasks, links between them, milestones and the critical path. Each plan is open to "
            "everyone here or only to the people you choose."
        ),
        "products.gantt.q.first_plan": "First plan",
        "products.gantt.q.first_plan.help": "Optional: its name. It starts today.",
        "products.gantt.q.template": "Template for the first plan",
        "products.gantt.q.template.help": "What the plan starts with. You can change all of it later.",
        "products.gantt.role.member": "Member",
        "products.gantt.role.planner": "Planner",
        "products.gantt.page.home": "Plans",
        "products.gantt.page.templates": "Templates",
        "products.permission.gantt_plan_make": "Make Gantt plans",
        "products.permission.gantt_plan_make.hint": (
            "Makes new plans, and manages those. Other people’s plans: only where one of their managers adds them."
        ),
        "products.gantt_missing": (
            "Gantt plans aren’t set up here. Ask the organization’s administrators to add Gantt plans."
        ),
        "products.not_a_gantt_plan": "There’s no such plan, or you can’t see it.",
        "products.gantt_not_allowed": "Your role in this plan doesn’t allow this. Ask one of the plan’s managers.",
        "products.gantt_plan_stale": (
            "Someone changed this plan in the meantime, so nothing was saved. Look at it again and repeat your change."
        ),
        "products.gantt_unit_fixed": (
            "Whether a plan counts in days or in times is chosen when it’s made. Make a new plan for the other one."
        ),
        "products.not_a_gantt_member": "This person isn’t listed in the plan.",
        "products.gantt_last_manager": "A plan needs a manager: make someone else a manager first.",
        "products.gantt_owner_stays": "The plan’s owner is always one of its managers: choose another owner first.",
        "products.gantt_no_candidate": "Choose someone from People who has an account here.",
        "products.gantt_no_access": (
            "This person can’t open Gantt plans. Ask the organization’s administrators to give them a role there first."
        ),
        # A plan's changes (M12 spec §4.3)
        "products.gantt_task_changed": (
            "{inside, select, yes {{count, plural, one {Someone added or changed “{name}” in “{group}” in the "
            "meantime} other {Someone added or changed # tasks in “{group}” in the meantime, “{name}” among them}}} "
            "other {{count, plural, one {Someone changed “{name}” in the meantime} other {Someone changed # of "
            "these tasks in the meantime, “{name}” among them}}}}, so nothing was saved. Look at the plan as it is "
            "now and repeat your change."
        ),
        "products.gantt_id_taken": "Your change couldn’t be saved. Reload the plan and try again.",
        "products.gantt_change_reused": "Your change couldn’t be saved. Reload the plan and try again.",
        "products.gantt_archived": (
            "This plan is archived, so it can’t be changed. One of its managers can bring it back."
        ),
        "products.gantt_task_gone": "This task isn’t in the plan any more: someone deleted it.",
        "products.gantt_place_gone": (
            "The task to put this one after was moved or deleted in the meantime. Look at the plan again."
        ),
        "products.gantt_link_gone": "This link isn’t in the plan any more: someone deleted it.",
        "products.gantt_period_gone": "This marked period isn’t in the plan any more: someone deleted it.",
        "products.gantt_ends_before_start": "The end has to be after the start.",
        "products.gantt_of_its_tasks": "This comes from the tasks in “{name}”. Change those instead.",
        "products.gantt_group_without_dates": "None of the tasks in “{name}” has dates yet, so it can’t be moved.",
        "products.gantt_move_into_itself": "“{name}” can’t be put into itself or into one of its own tasks.",
        "products.gantt_link_itself": "A task can’t be linked to itself.",
        "products.gantt_link_exists": "There’s a link from “{source}” to “{target}” already. Change that one instead.",
        "products.gantt_link_ancestor": "“{source}” and “{target}” can’t be linked: one of them is in the other.",
        "products.gantt_link_group_type": (
            "The link from “{source}” to “{target}” can’t be of this kind, since there are tasks inside one of them: "
            "a link can only leave such a one at its end and reach it at its start."
        ),
        "products.gantt_link_circle": (
            "These tasks would wait for each other: {names}. Remove one of the links between them."
        ),
        "products.gantt_milestone_length": "“{name}” is a single moment, so it has no length.",
        "products.gantt_milestone_progress": "“{name}” is either reached (100%) or not (0%).",
        "products.gantt_status_progress": (
            "Only a finished task is at 100%, and a finished one always is. Change the status or the progress."
        ),
        "products.gantt_status_unknown": "This plan doesn’t have this status any more. Choose another one.",
        "products.gantt_status_used": (
            "{count, plural, one {# task has the status “{name}”. Choose the status it gets instead.} other {# tasks "
            "have the status “{name}”. Choose the status they get instead.}}"
        ),
        "products.gantt_status_needed": (
            "{category, select, todo {A plan needs a status for tasks that haven’t been started.} other {A plan needs "
            "a status for finished tasks.}}"
        ),
        "products.gantt_settings_full": (
            "The plan’s fields, statuses and words can have at most {max, number} characters together. Leave out some "
            "options, or shorten them."
        ),
        "products.gantt_plan_full": "A plan can have at most {max, number} tasks. Put the others into a second plan.",
        "products.gantt_copy_first": "Copy before you make the other changes: they may move what you copy.",
        "products.gantt_too_many_links": "A plan can have at most {max, number} links.",
        "products.gantt_too_many_periods": "A plan can have at most {max, number} marked periods.",
        "products.gantt_notes_full": (
            "The notes and the other texts of a plan can have at most {max, number} characters together. Shorten some "
            "of them."
        ),
        "products.gantt_out_of_range": (
            "“{name}” would be before 1970 or after 2199. A plan’s dates have to be between them."
        ),
        "products.gantt_held_by_link": (
            "“{name}” can’t be there because of its link with “{by}”. It’s now as close as the link allows."
        ),
        "products.gantt_held_by_plan": (
            "“{name}” can’t be there: that’s before the plan starts or after it ends. It’s now as close as the plan "
            "allows."
        ),
        "products.gantt_group_stayed": (
            "{count, plural, one {# task in “{name}” stayed where it was, because it’s fixed or already started.} "
            "other {# tasks in “{name}” stayed where they were, because they’re fixed or already started.}}"
        ),
        # Undo and redo (M12 spec §4.6)
        "products.gantt_nothing_to_undo": "There’s nothing of yours to undo in this plan.",
        "products.gantt_nothing_to_redo": "There’s nothing to redo: you undid nothing, or changed something since.",
        "products.gantt_undo_changed": (
            "{who, select, person {{person} has changed or deleted “{name}” since} former {A former user has changed "
            "or deleted “{name}” since} other {“{name}” has been changed or deleted since}}. So that this isn’t lost, "
            "everything stays as it is."
        ),
        "products.gantt_undo_plan_changed": (
            "{who, select, person {{person} has changed the plan’s start, end or direction since} former {A former "
            "user has changed the plan’s start, end or direction since} other {The plan’s start, end or direction has "
            "been changed since}}. So that this isn’t lost, everything stays as it is."
        ),
        "products.gantt_undo_settings_changed": (
            "{who, select, person {{person} has changed the plan’s fields, statuses or words since} former {A former "
            "user has changed the plan’s fields, statuses or words since} other {The plan’s fields, statuses or words "
            "have been changed since}}. So that this isn’t lost, everything stays as it is."
        ),
        "products.gantt_undo_parent_gone": (
            "“{name}” can’t go back to where it was: {who, select, person {{person} has deleted what it was in} "
            "former {a former user has deleted what it was in} other {what it was in isn’t there any more}}."
        ),
        "products.gantt_changes_gone": "This plan has changed a lot in the meantime. Please load it again.",
        # Saved views (M12 spec §5.1)
        "products.not_a_gantt_view": "This view isn’t there any more, or it isn’t yours.",
        "products.gantt_view_name_taken": "There’s a view named “{name}” already. Choose another name.",
        "products.gantt_view_stays_shared": (
            "Others may use this view by now, so it stays shared. Save your own view under another name instead."
        ),
        "products.gantt_too_many_views": (
            "There can be at most {max, number} shared views in a plan, and as many of your own. Delete one first."
        ),
        # Plan templates (M12 spec §4.5)
        "products.gantt.template.blank": "Empty plan",
        "products.gantt.template.client_project": "Client project",
        "products.gantt.template.construction": "Construction",
        "products.gantt.template.event": "Event",
        "products.gantt.template.product_launch": "Product launch",
        "products.not_a_gantt_template": "This template isn’t there any more. Choose another one.",
        "products.gantt_template_broken": (
            "This template can’t be used: {reason, select, format {it was made by a newer version} twice {“{where}” is "
            "there twice} unknown {“{where}” isn’t there} other {“{where}” isn’t as it has to be}}. Save it again from "
            "its plan, or choose another one."
        ),
        "products.gantt_template_unit": (
            "{unit, select, time {This template counts in times, and the plan in days.} other {This template counts in "
            "days, and the plan in times.}} Choose the same for both."
        ),
        "products.gantt_template_name_taken": "There’s a template named “{name}” already. Choose another name.",
        "products.gantt_too_many_templates": "There can be at most {max, number} templates. Delete one first.",
    },
    "de": {
        "products.plugin.name": "Produkte",
        "products.plugin.about": (
            "Urlaub, Geräte & Räume, Ressourcenplanung und Gantt-Pläne, mit den gemeinsamen Personen und Standorten."
        ),
        "products.people_not_ready": "Personen sind noch nicht eingerichtet: Geben Sie zuerst Land und Zeitzone des "
        "Unternehmens an.",
        "products.location.name": "Standort",
        "products.location_unknown": "Diesen Standort gibt es nicht.",
        "products.location_in_use": "An diesem Standort arbeiten Personen: Ordnen Sie sie zuerst einem anderen zu.",
        "products.location_last": "Die Organisation braucht mindestens einen Standort.",
        "products.unknown_account": "Dieses Konto gibt es in dieser Organisation nicht.",
        "products.account_linked": "Dieses Konto ist bereits mit einer anderen Person verknüpft.",
        "products.not_a_person": "Dies ist keine Person im Personenverzeichnis.",
        "products.person_type_kept": "Der Personentyp des Personenverzeichnisses kann nicht gelöscht werden.",
        "products.person_type_people": (
            "Der Personentyp des Personenverzeichnisses enthält immer Personen: Das lässt sich nicht abschalten."
        ),
        "products.equipment_no_people": "Geräte & Räume bucht Gegenstände, niemals Personen.",
        "products.person_field_kept": "Dieses Feld gehört zum Personenverzeichnis: Es kann nicht entfernt werden und "
        "keinen anderen Typ bekommen.",
        "products.leave_not_active": "Die Urlaubsverwaltung ist in dieser Organisation nicht hinzugefügt.",
        "products.leave_last_counted_type": "Mindestens eine Abwesenheitsart muss auf den Urlaubsanspruch zählen.",
        "products.leave_allowance_unused": (
            "Auf „{name}“ würde keine Abwesenheitsart mehr zählen: Der Anspruch würde gelöscht."
        ),
        "products.leave_allowance_name_taken": (
            "Einen Anspruch „{name}“ gibt es bereits. Wählen Sie einen anderen Namen."
        ),
        "products.leave_counts_changed": (
            "Inzwischen hat sich etwas geändert, und die Änderung bewirkt nun etwas anderes. Sehen Sie sie sich vor "
            "dem Speichern noch einmal an."
        ),
        "products.leave_year_carried": (
            "Das Urlaubsjahr lässt sich nicht verschieben: Für „{name}“ wurden bereits Tage übertragen, und die "
            "gehören zum Urlaubsjahr, wie es jetzt ist. Soll es trotzdem verschoben werden: den Übertrag für „{name}“ "
            "ausschalten, die übertragenen Tage von einem Admin unter „Erweitert“ löschen lassen und dann den ersten "
            "Monat ändern."
        ),
        "products.not_a_leave_type": "Diese Abwesenheitsart gibt es nicht.",
        "products.not_a_leave_quota": "Diesen Anspruch gibt es nicht.",
        "products.not_a_location": "Diesen Standort gibt es nicht.",
        "products.permission.people_manage": "Personen verwalten",
        "products.permission.people_manage.hint": (
            "Fügt Personen hinzu, ändert und entfernt sie und sieht ihre privaten Angaben."
        ),
        "products.permission.people_manage_planning": "Teams, Tätigkeiten und Kenntnisse bearbeiten",
        "products.permission.people_manage_planning.hint": (
            "Wählt sie bei jeder Person aus, aber nicht, was zur Auswahl steht; dazu die offenen Stellen der "
            "Ressourcenplanung."
        ),
        "products.permission.location_manage": "Standorte verwalten",
        "products.permission.location_manage.hint": (
            "Legt Standorte an, ändert und löscht sie, mit Feiertagen, Zeitzone und Arbeitswoche."
        ),
        "products.permission.people_invite": "Personen einladen",
        "products.permission.people_invite.hint": "Lädt die Personen aus „Personen“ ein, sich anzumelden.",
        "products.permission.directory_search": "Im Verzeichnis suchen",
        "products.permission.directory_search.hint": (
            "Findet alle Mitglieder und Gruppen der Organisation, um sie in einem Formular auszuwählen."
        ),
        "products.leave.name": "Urlaub",
        "products.leave.description": (
            "Urlaubsanträge, genehmigt von der Führungskraft und dann der Personalabteilung; Ansprüche pro "
            "Standort mit Übertrag und anteiliger Berechnung; Krankheit, die Kollegen nur als abwesend sehen."
        ),
        "products.leave.q.year_start_month": "Erster Monat des Urlaubsjahres",
        "products.leave.q.year_start_month.help": "Januar: Das Urlaubsjahr ist das Kalenderjahr.",
        "products.leave.q.days": "Urlaubstage pro Jahr",
        "products.leave.q.days.help": (
            "Für Vollzeitbeschäftigte. Später kann jeder Standort eigene haben und jede Person eigene."
        ),
        "products.leave.q.leave_types": "Abwesenheitsarten",
        "products.leave.q.leave_types.help": (
            "Behalten Sie einen Namen, bleiben seine Einstellungen; ändern Sie ihn, wird die Art umbenannt; "
            "weitere Namen ergeben weitere Arten. Alles lässt sich in den Einstellungen ändern."
        ),
        "products.leave.q.max_away": "Höchstens gleichzeitig abwesend pro Team",
        "products.leave.q.max_away.help": "Mehr ergibt eine Warnung, keine Ablehnung des Antrags.",
        "products.leave.role.employee": "Beschäftigte",
        "products.leave.role.hr": "Personalabteilung",
        "products.leave.page.home": "Mein Urlaub",
        "products.leave.page.calendar": "Teamkalender",
        "products.leave.page.approvals": "Genehmigungen",
        "products.leave.page.reports": "Berichte",
        "products.leave.page.settings": "Einstellungen",
        "products.leave.notice.requested.title": "{resource} hat beantragt: {type}",
        "products.leave_waiting.name": "Ein Urlaubsantrag wartet noch auf Sie",
        "products.leave_waiting.title": "Ein Antrag auf {type} von {person} wartet noch auf Sie",
        "products.leave_waiting.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.1": "{start} – {end}",
        "products.leave.notice.stage_approved.title": (
            "{actor} hat die erste Stufe eines Antrags auf {type} für {resource} genehmigt"
        ),
        "products.leave.notice.stage_approved.line.1": "{start} – {end}",
        "products.leave.notice.approved.title": "{type} für {resource} genehmigt",
        "products.leave.notice.approved.line.1": "{start} – {end}",
        "products.leave.notice.declined.title": "{type} für {resource} abgelehnt",
        "products.leave.notice.declined.line.1": "{start} – {end}",
        "products.leave.notice.withdrawn.title": "{type} für {resource} zurückgezogen",
        "products.leave.notice.withdrawn.line.1": "{start} – {end}",
        "products.leave.notice.requested.line.2": "Kommentar: {comment}",
        "products.leave.notice.stage_approved.line.2": "Wartet auf: {stage}",
        "products.leave.notice.stage_approved.line.3": "Kommentar: {comment}",
        "products.leave.notice.approved.line.2": "Kommentar: {comment}",
        "products.leave.notice.declined.line.2": "Kommentar: {comment}",
        "products.leave.notice.withdrawn.line.2": "Kommentar: {comment}",
        "products.leave.notice.missing.type": "Abwesenheit",
        "products.leave.notice.missing.resource": "jemanden",
        "products.leave.notice.requested.missing.resource": "jemand",
        "products.leave_waiting.missing.type": "Abwesenheit",
        "products.leave_waiting.missing.person": "jemandem",
        "products.equipment.notice.missing.type": "Geräte",
        "products.equipment.notice.missing.resource": "ein Gegenstand",
        "products.equipment_return_due.missing.resource": "ein Gegenstand",
        "products.qualification_expiring.missing.item": "einen Gegenstand",
        "products.planning.notice.missing.type": "ein Projekt",
        "products.planning.notice.missing.resource": "jemandem",
        "products.permission.catalogue_manage": "Gerätekatalog verwalten",
        "products.permission.catalogue_manage.hint": (
            "Legt die Gegenstände und Kategorien von Geräte & Räume an, ändert und löscht sie."
        ),
        "products.permission.equipment_out_of_service": "Gegenstände außer Betrieb nehmen",
        "products.permission.equipment_out_of_service.hint": (
            "Sperrt einen Gegenstand, etwa für eine Reparatur, auch wo er gebucht ist."
        ),
        "products.equipment_not_active": "Geräte & Räume ist in dieser Organisation nicht hinzugefügt.",
        "products.not_a_category": "Diese Kategorie gibt es nicht.",
        "products.not_an_item": "Diesen Gegenstand gibt es nicht.",
        "products.category_in_use": (
            "Diese Kategorie hat noch Gegenstände oder Buchungen: Verschieben oder löschen Sie diese zuerst."
        ),
        "products.category_name_taken": "Der Name „{name}“ ist bereits vergeben. Wählen Sie einen anderen Namen.",
        "products.field_kept": (
            "Das Bild und das Feld „Verantwortlich“ gehören zu jeder Kategorie: Sie können weder entfernt werden noch "
            "einen anderen Typ bekommen."
        ),
        "products.rules_full": (
            "Diese Kategorie hat bereits so viele Buchungsregeln wie möglich ({max}): Geben Sie Gegenständen dieselben "
            "Grenzen wie anderen, oder entfernen Sie einige."
        ),
        "products.rule_in_advanced": (
            "Für diesen Gegenstand ist unter „Erweitert“ eine Warnung {kind, select, notice {zur Vorlaufzeit} other "
            "{zur Dauer}} eingerichtet: Ändern Sie sie dort."
        ),
        "products.group_not_empty": (
            "{entries, plural, one {In dieser Gruppe ist noch ein Eintrag} other {In dieser Gruppe sind noch # "
            "Einträge}}: Verschieben oder entfernen Sie diese zuerst."
        ),
        "products.category_kept": (
            "Das gehört zu einer Kategorie von Geräte & Räume: Löschen Sie stattdessen die Kategorie im Katalog."
        ),
        "products.qualified.name": "Nur für Eingewiesene",
        "products.desk_only.name": "Nur durch die Ausgabe",
        "products.not_qualified": (
            "Dafür ist eine Einweisung nötig, die diese Person nicht hat. Fragen Sie die Geräteverwaltung."
        ),
        "products.qualification_expired": "Die Einweisung dafür gilt nicht bis zum Ende der Buchung.",
        "products.qualification_exists": "Diese Person hat diese Einweisung bereits: Ändern Sie stattdessen ihr Ende.",
        "products.not_a_qualification": "Diese Einweisung gibt es nicht.",
        "products.maintenance_by_desk": (
            "Wartungen plant die Ausgabe: Nehmen Sie den Gegenstand stattdessen außer Betrieb."
        ),
        "products.maintenance_gone": (
            "„Wartung“ wurde aus Geräte & Räume gelöscht, daher lässt sich nichts außer Betrieb nehmen. Wenden Sie "
            "sich an die Administratoren der Organisation."
        ),
        "products.already_out_of_service": (
            "{left, plural, =0 {Das ist in dieser Zeit bereits außer Betrieb.} one {In dieser Zeit ist nur noch "
            "ein Stück in Betrieb.} other {In dieser Zeit sind nur noch # Stück in Betrieb.}}"
        ),
        "products.outage_over": "Das ist bereits wieder in Betrieb.",
        "products.not_back_yet": "Es ist von einer früheren Ausleihe noch nicht zurück.",
        "products.out_of_service_then": "{resource_name} ist dann außer Betrieb.",
        "products.not_an_outage": "Dazu ist nichts außer Betrieb.",
        "products.equipment_return_due.name": "Etwas Ausgeliehenes muss zurückgegeben werden",
        "products.equipment_return_due.title": "{resource}: Rückgabe steht an",
        "products.equipment_return_due.line.1": "Bitte geben Sie es bis {end} zurück.",
        "products.qualification_expiring.name": "Eine Ihrer Einweisungen endet bald",
        "products.qualification_expiring.title": "Ihre Einweisung für {item} endet bald",
        "products.qualification_expiring.line.1": "Gültig bis {until}",
        "products.qualifications_expiring.name": "Einweisungen enden bald (für die Geräteverwaltung)",
        "products.qualifications_expiring.title": "Bald endende Einweisungen: {count}",
        "products.qualifications_expiring.line.1": "Die erste endet am {until}",
        "products.equipment.name": "Geräte & Räume",
        "products.equipment.description": (
            "Geräte, Leihgeräte und Besprechungsräume: gebucht von eingewiesenen Personen, genehmigt von der "
            "verantwortlichen Person, ausgegeben und zurückgenommen an der Ausgabe."
        ),
        "products.equipment.q.sites": "Standorte",
        "products.equipment.q.sites.help": (
            "Gebäude oder Orte, an denen sich die Gegenstände befinden. Räume und Labore lassen sich darin später "
            "anlegen."
        ),
        "products.equipment.q.opening": "Öffnet um",
        "products.equipment.q.opening.help": (
            "Montag bis Freitag. Kategorien und einzelne Gegenstände können später eigene Zeiten haben."
        ),
        "products.equipment.q.closing": "Schließt um",
        "products.equipment.q.closing.help": "Buchungen beginnen und enden innerhalb der Öffnungszeiten.",
        "products.equipment.q.categories": "Kategorien",
        "products.equipment.q.categories.help": (
            "Behalten Sie einen Namen, um seine Regeln zu behalten: Geräte brauchen eine Genehmigung, Leihgeräte "
            "gibt die Ausgabe aus, Besprechungsräume werden in 15-Minuten-Schritten gebucht. Neue Namen beginnen "
            "wie Leihgeräte."
        ),
        "products.equipment.role.borrower": "Nutzerin oder Nutzer",
        "products.equipment.role.desk": "Ausgabe",
        "products.equipment.role.admin": "Geräteverwaltung",
        "products.equipment.page.home": "Suchen & buchen",
        "products.equipment.page.calendar": "Räume",
        "products.equipment.page.bookings": "Meine Buchungen",
        "products.equipment.page.desk": "Heute an der Ausgabe",
        "products.equipment.page.all": "Alle Buchungen",
        "products.equipment.page.catalogue": "Katalog",
        "products.equipment.page.qualifications": "Einweisungen",
        "products.equipment.page.reports": "Berichte",
        "products.equipment.page.settings": "Einstellungen",
        "products.equipment.notice.requested.title": "Eine Buchungsanfrage wartet auf Sie: {resource} ({type})",
        "products.equipment.notice.booked_for_you.title": "Für Sie gebucht: {resource} ({type})",
        "products.equipment.notice.approved.title": "Buchung genehmigt: {resource} ({type})",
        "products.equipment.notice.declined.title": "Buchung abgelehnt: {resource} ({type})",
        "products.equipment.notice.overdue.title": "Überfällig: {resource}, Rückgabe war fällig {end}",
        "products.equipment.notice.requested.line.1": "{start} – {end}",
        "products.equipment.notice.booked_for_you.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.1": "{start} – {end}",
        "products.equipment.notice.declined.line.1": "{start} – {end}",
        "products.equipment.notice.approved.line.2": "Kommentar: {comment}",
        "products.equipment.notice.declined.line.2": "Kommentar: {comment}",
        "products.equipment.notice.overdue.line.1": (
            "Falls Sie es haben, bringen Sie es bitte zurück oder bitten Sie die Ausgabe um mehr Zeit."
        ),
        # Buchungslinks ohne Anmeldung (M10 spec §6.5)
        "products.link_gone": "Dieser Buchungslink ist nicht in Gebrauch.",
        "products.link_exists": "Dafür gibt es bereits einen Buchungslink.",
        "products.links_full": "Die Organisation hat {max, number} Buchungslinks, mehr sind nicht möglich.",
        "products.link_qualified": (
            "Das dürfen nur eingewiesene Personen buchen, und Gäste haben keine Einweisung: Ein Buchungslink ist "
            "dafür nicht möglich."
        ),
        "products.not_a_link": "Diesen Buchungslink gibt es nicht.",
        "products.visitors_unsupported": "Dieser Server nimmt keine Buchungen von Gästen an.",
        "products.not_a_visit": "Zu dieser Buchung ist nichts über einen Gast gespeichert.",
        "products.visit_gone": "Unter dieser Adresse gibt es keine Buchung.",
        "products.visit_taken": "Zu dieser Zeit ist es nicht frei.",
        "products.visit_refused": "Zu dieser Zeit kann es nicht gebucht werden.",
        "products.visit_not_bookable": "Zu dieser Zeit kann es nicht gebucht werden.",
        "products.link_last_day": "Über diesen Link sind Buchungen bis {last_day} möglich.",
        "products.visit_too_many": "Zurzeit gibt es zu viele Anfragen. Versuchen Sie es später noch einmal.",
        "products.visit_ahead": "Sie haben {max, number} anstehende Buchungen, mehr sind nicht möglich.",
        "products.visit_out": "Der Gegenstand wurde ausgegeben und ist noch nicht zurück. Geben Sie ihn zuerst zurück.",
        "products.visit_over": "Die Buchung ist vorbei oder wurde bereits storniert oder abgelehnt.",
        "products.visitor.open": "Meine Buchung öffnen",
        "products.visitor.confirm.title": "Bestätigen Sie Ihre Buchungsanfrage: {item}",
        "products.visitor.confirm.line.1": "{start} – {end}",
        "products.visitor.confirm.line.2": (
            "Jemand hat diese Buchung bei {organization} angefragt und Ihre E-Mail-Adresse angegeben. Gebucht wird "
            "erst, wenn Sie sie innerhalb von 24 Stunden bestätigen."
        ),
        "products.visitor.confirm.line.3": (
            "Wenn Sie das nicht waren, müssen Sie nichts tun: Ihre Adresse wird gelöscht."
        ),
        "products.visitor.confirm.action": "Ansehen und bestätigen",
        "products.visitor.approved.title": "Buchung genehmigt: {item}",
        "products.visitor.approved.line.1": "{start} – {end}",
        "products.visitor.approved.line.2": "Bei: {organization}",
        "products.visitor.approved.line.3": "Kommentar: {comment}",
        "products.visitor.declined.title": "Buchung abgelehnt: {item}",
        "products.visitor.declined.line.1": "{start} – {end}",
        "products.visitor.declined.line.2": "Bei: {organization}",
        "products.visitor.declined.line.3": "Kommentar: {comment}",
        "products.visitor.cancelled.title": "Buchung storniert: {item}",
        "products.visitor.cancelled.line.1": "{start} – {end}",
        "products.visitor.cancelled.line.2": "Bei: {organization}",
        "products.visitor.cancelled.line.3": "Kommentar: {comment}",
        "products.visitor.updated.title": "Buchung geändert: {item}",
        "products.visitor.updated.line.1": "Jetzt: {start} – {end}",
        "products.visitor.updated.line.2": "Bei: {organization}",
        "products.visitor.overdue.title": "Überfällig: {item}, Rückgabe war fällig {end}",
        "products.visitor.overdue.line.1": (
            "Bitte bringen Sie es zu {organization} zurück oder bitten Sie dort um mehr Zeit."
        ),
        # Ressourcenplanung (M10 spec §7)
        "products.planning.name": "Ressourcenplanung",
        "products.planning.description": (
            "Wer an welchem Projekt arbeitet und wie viel: Personen und offene Stellen nach Team, Zuteilungen in "
            "Stunden pro Tag, Budgets, und wer überplant ist."
        ),
        "products.planning.q.teams": "Teams",
        "products.planning.q.teams.help": (
            "Die Planung zeigt Personen nach Team. Weitere Teams können Sie später hinzufügen."
        ),
        "products.planning.q.first_project": "Erstes Projekt",
        "products.planning.q.first_project.help": "Optional: Weitere Projekte können Sie später hinzufügen.",
        "products.planning.role.member": "Teammitglied",
        "products.planning.role.planner": "Planer",
        "products.planning.page.home": "Einsatzplan",
        "products.planning.page.mine": "Mein Zeitplan",
        "products.planning.page.projects": "Projekte",
        "products.planning.page.reports": "Berichte",
        "products.planning.page.settings": "Einstellungen",
        "products.planning.notice.booking.booked_for_you.title": "Sie sind für {type} eingeplant",
        "products.planning.notice.booking.changed.title": "Zuteilung von {resource} für {type} wurde geändert",
        "products.planning.notice.booking.deleted.title": "Zuteilung von {resource} für {type} wurde entfernt",
        "products.planning.notice.series.booked_for_you.title": "Sie sind wiederkehrend für {type} eingeplant",
        "products.planning.notice.series.changed.title": (
            "Wiederkehrende Zuteilung von {resource} für {type} wurde geändert"
        ),
        "products.planning.notice.series.deleted.title": (
            "Wiederkehrende Zuteilung von {resource} für {type} wurde entfernt"
        ),
        "products.planning.notice.booking.booked_for_you.line.1": "{start} – {end}",
        "products.planning.notice.booking.changed.line.1": "{start} – {end}",
        "products.planning.notice.booking.deleted.line.1": "{start} – {end}",
        "products.planning.notice.series.booked_for_you.line.1": "Zuerst {start} – {end}",
        "products.planning.notice.series.changed.line.1": "Zuerst {start} – {end}",
        "products.planning.notice.series.deleted.line.1": "Zuerst {start} – {end}",
        "products.planning_missing": (
            "Die Ressourcenplanung ist hier nicht eingerichtet, oder ihre Projektvorlage wurde gelöscht. Bitten Sie "
            "die Administratoren der Organisation, die Ressourcenplanung erneut hinzuzufügen."
        ),
        "products.not_a_client": "Diesen Kunden gibt es nicht.",
        "products.client_name_taken": "Einen Kunden „{name}“ gibt es bereits. Wählen Sie einen anderen Namen.",
        "products.not_a_project": "Dieses Projekt gibt es nicht.",
        "products.project_name_taken": "Ein Projekt „{name}“ gibt es bereits. Wählen Sie einen anderen Namen.",
        "products.not_a_role": "Diese offene Stelle gibt es nicht.",
        "products.role_in_use": (
            "{allocations, plural, one {Diese offene Stelle hat noch eine kommende Zuteilung} other {Diese offene "
            "Stelle hat noch # kommende Zuteilungen}}. Geben Sie sie zuerst einer Person, oder entfernen Sie sie."
        ),
        # Swap in a person (M10 spec §7.1)
        "products.swap_stale": (
            "Eine Zuteilung dieser offenen Stelle wurde inzwischen geändert, deshalb wurde nichts verschoben. Sehen "
            "Sie sie erneut an und tauschen Sie noch einmal."
        ),
        # Gantt-Pläne (M12 spec §4.1, §5.2)
        "products.gantt.name": "Gantt-Pläne",
        "products.gantt.description": (
            "Projektpläne mit Aufgaben, Verknüpfungen zwischen ihnen, Meilensteinen und dem kritischen Pfad. Jeder "
            "Plan ist für alle hier offen oder nur für die Personen, die Sie auswählen."
        ),
        "products.gantt.q.first_plan": "Erster Plan",
        "products.gantt.q.first_plan.help": "Optional: sein Name. Er beginnt heute.",
        "products.gantt.q.template": "Vorlage für den ersten Plan",
        "products.gantt.q.template.help": "Womit der Plan beginnt. Sie können später alles daran ändern.",
        "products.gantt.role.member": "Mitglied",
        "products.gantt.role.planner": "Planer",
        "products.gantt.page.home": "Pläne",
        "products.gantt.page.templates": "Vorlagen",
        "products.permission.gantt_plan_make": "Gantt-Pläne anlegen",
        "products.permission.gantt_plan_make.hint": (
            "Legt neue Pläne an und verwaltet diese. Pläne anderer: nur, wenn deren Verwalter sie hinzufügen."
        ),
        "products.gantt_missing": (
            "Gantt-Pläne sind hier nicht eingerichtet. Bitten Sie die Administratoren der Organisation, die "
            "Gantt-Pläne hinzuzufügen."
        ),
        "products.not_a_gantt_plan": "Diesen Plan gibt es nicht, oder Sie können ihn nicht sehen.",
        "products.gantt_not_allowed": (
            "Ihre Rolle in diesem Plan erlaubt das nicht. Wenden Sie sich an einen der Verwalter des Plans."
        ),
        "products.gantt_plan_stale": (
            "Dieser Plan wurde inzwischen geändert, deshalb wurde nichts gespeichert. Sehen Sie ihn erneut an und "
            "wiederholen Sie Ihre Änderung."
        ),
        "products.gantt_unit_fixed": (
            "Ob ein Plan in Tagen oder in Uhrzeiten rechnet, wird beim Anlegen festgelegt. Legen Sie dafür einen neuen "
            "Plan an."
        ),
        "products.not_a_gantt_member": "Diese Person ist im Plan nicht aufgeführt.",
        "products.gantt_last_manager": (
            "Ein Plan braucht einen Verwalter: Machen Sie zuerst eine andere Person zum Verwalter."
        ),
        "products.gantt_owner_stays": (
            "Der Besitzer des Plans gehört immer zu seinen Verwaltern: Wählen Sie zuerst einen anderen Besitzer."
        ),
        "products.gantt_no_candidate": "Wählen Sie jemanden aus „Personen“, der hier ein Konto hat.",
        "products.gantt_no_access": (
            "Diese Person kann die Gantt-Pläne nicht öffnen. Bitten Sie die Administratoren der Organisation, ihr dort "
            "zuerst eine Rolle zu geben."
        ),
        # A plan's changes (M12 spec §4.3)
        "products.gantt_task_changed": (
            "{inside, select, yes {{count, plural, one {In „{group}“ wurde „{name}“ inzwischen hinzugefügt oder "
            "geändert} other {In „{group}“ wurden # Aufgaben inzwischen hinzugefügt oder geändert, darunter "
            "„{name}“}}} other {{count, plural, one {„{name}“ wurde inzwischen geändert} other {# dieser Aufgaben "
            "wurden inzwischen geändert, darunter „{name}“}}}}, deshalb wurde nichts gespeichert. Sehen Sie sich "
            "den Plan an, wie er jetzt ist, und wiederholen Sie Ihre Änderung."
        ),
        "products.gantt_id_taken": (
            "Ihre Änderung konnte nicht gespeichert werden. Laden Sie den Plan neu und versuchen Sie es noch einmal."
        ),
        "products.gantt_change_reused": (
            "Ihre Änderung konnte nicht gespeichert werden. Laden Sie den Plan neu und versuchen Sie es noch einmal."
        ),
        "products.gantt_archived": (
            "Dieser Plan ist archiviert und kann nicht geändert werden. Einer seiner Verwalter kann ihn zurückholen."
        ),
        "products.gantt_task_gone": "Diese Aufgabe ist nicht mehr im Plan: Sie wurde gelöscht.",
        "products.gantt_place_gone": (
            "Die Aufgabe, nach der diese stehen soll, wurde inzwischen verschoben oder gelöscht. Sehen Sie sich den "
            "Plan noch einmal an."
        ),
        "products.gantt_link_gone": "Diese Verknüpfung ist nicht mehr im Plan: Sie wurde gelöscht.",
        "products.gantt_period_gone": "Dieser markierte Zeitraum ist nicht mehr im Plan: Er wurde gelöscht.",
        "products.gantt_ends_before_start": "Das Ende muss nach dem Start liegen.",
        "products.gantt_of_its_tasks": "Das ergibt sich aus den Aufgaben in „{name}“. Ändern Sie stattdessen diese.",
        "products.gantt_group_without_dates": (
            "Noch keine Aufgabe in „{name}“ hat Termine, deshalb lässt sich „{name}“ nicht verschieben."
        ),
        "products.gantt_move_into_itself": (
            "„{name}“ kann nicht in sich selbst oder in eine der eigenen Aufgaben verschoben werden."
        ),
        "products.gantt_link_itself": "Eine Aufgabe kann nicht mit sich selbst verknüpft werden.",
        "products.gantt_link_exists": (
            "Von „{source}“ zu „{target}“ gibt es schon eine Verknüpfung. Ändern Sie stattdessen diese."
        ),
        "products.gantt_link_ancestor": (
            "„{source}“ und „{target}“ können nicht verknüpft werden: Eine gehört zur anderen."
        ),
        "products.gantt_link_group_type": (
            "Die Verknüpfung von „{source}“ zu „{target}“ kann nicht von dieser Art sein, weil eine von beiden weitere "
            "Aufgaben enthält: Von ihr kann eine Verknüpfung nur am Ende ausgehen, und zu ihr nur zum Start führen."
        ),
        "products.gantt_link_circle": (
            "Diese Aufgaben würden aufeinander warten: {names}. Entfernen Sie eine der Verknüpfungen zwischen ihnen."
        ),
        "products.gantt_milestone_length": "„{name}“ ist ein einzelner Zeitpunkt und hat deshalb keine Dauer.",
        "products.gantt_milestone_progress": "„{name}“ ist entweder erreicht (100 %) oder nicht (0 %).",
        "products.gantt_status_progress": (
            "Nur eine erledigte Aufgabe steht auf 100 %, und eine erledigte immer. Ändern Sie den Status oder den "
            "Fortschritt."
        ),
        "products.gantt_status_unknown": "Diesen Status gibt es in diesem Plan nicht mehr. Wählen Sie einen anderen.",
        "products.gantt_status_used": (
            "{count, plural, one {# Aufgabe hat den Status „{name}“. Wählen Sie den Status, den sie stattdessen "
            "bekommt.} other {# Aufgaben haben den Status „{name}“. Wählen Sie den Status, den sie stattdessen "
            "bekommen.}}"
        ),
        "products.gantt_status_needed": (
            "{category, select, todo {Ein Plan braucht einen Status für Aufgaben, die noch offen sind.} other {Ein "
            "Plan braucht einen Status für erledigte Aufgaben.}}"
        ),
        "products.gantt_settings_full": (
            "Die Felder, Status und Bezeichnungen des Plans können zusammen höchstens {max, number} Zeichen haben. "
            "Lassen Sie einige Auswahlmöglichkeiten weg, oder kürzen Sie sie."
        ),
        "products.gantt_copy_first": (
            "Kopieren Sie, bevor Sie anderes ändern: Das kann verschieben, was Sie kopieren."
        ),
        "products.gantt_plan_full": (
            "Ein Plan kann höchstens {max, number} Aufgaben haben. Legen Sie für die übrigen einen zweiten Plan an."
        ),
        "products.gantt_too_many_links": "Ein Plan kann höchstens {max, number} Verknüpfungen haben.",
        "products.gantt_too_many_periods": "Ein Plan kann höchstens {max, number} markierte Zeiträume haben.",
        "products.gantt_notes_full": (
            "Die Notizen und die anderen Texte eines Plans können zusammen höchstens {max, number} Zeichen haben. "
            "Kürzen Sie einige davon."
        ),
        "products.gantt_out_of_range": (
            "„{name}“ läge vor 1970 oder nach 2199. Die Termine eines Plans müssen dazwischen liegen."
        ),
        "products.gantt_held_by_link": (
            "„{name}“ kann dort wegen der Verknüpfung mit „{by}“ nicht stehen und steht jetzt so nah daran, wie die "
            "Verknüpfung es erlaubt."
        ),
        "products.gantt_held_by_plan": (
            "„{name}“ kann dort nicht stehen, weil das vor dem Start oder nach dem Ende des Plans liegt, und steht "
            "jetzt so nah daran, wie der Plan es erlaubt."
        ),
        "products.gantt_group_stayed": (
            "{count, plural, one {# Aufgabe in „{name}“ ist stehen geblieben, weil sie fest ist oder schon begonnen "
            "hat.} other {# Aufgaben in „{name}“ sind stehen geblieben, weil sie fest sind oder schon begonnen "
            "haben.}}"
        ),
        # Undo and redo (M12 spec §4.6)
        "products.gantt_nothing_to_undo": "Sie haben in diesem Plan nichts, was Sie rückgängig machen können.",
        "products.gantt_nothing_to_redo": (
            "Es gibt nichts zu wiederholen: Sie haben nichts rückgängig gemacht oder seitdem etwas geändert."
        ),
        "products.gantt_undo_changed": (
            "{who, select, person {{person} hat „{name}“ inzwischen geändert oder gelöscht} former {Ein ehemaliger "
            "Benutzer hat „{name}“ inzwischen geändert oder gelöscht} other {„{name}“ wurde inzwischen geändert oder "
            "gelöscht}}. Damit das nicht verloren geht, bleibt alles, wie es ist."
        ),
        "products.gantt_undo_plan_changed": (
            "{who, select, person {{person} hat Start, Ende oder Richtung des Plans inzwischen geändert} former {Ein "
            "ehemaliger Benutzer hat Start, Ende oder Richtung des Plans inzwischen geändert} other {Start, Ende "
            "oder Richtung des Plans wurden inzwischen geändert}}. Damit das nicht verloren geht, bleibt alles, wie es "
            "ist."
        ),
        "products.gantt_undo_settings_changed": (
            "{who, select, person {{person} hat Felder, Status oder Bezeichnungen des Plans inzwischen geändert} "
            "former {Ein ehemaliger Benutzer hat Felder, Status oder Bezeichnungen des Plans inzwischen geändert} "
            "other {Felder, Status oder Bezeichnungen des Plans wurden inzwischen geändert}}. Damit das nicht "
            "verloren geht, bleibt alles, wie es ist."
        ),
        "products.gantt_undo_parent_gone": (
            "„{name}“ kann nicht an den alten Platz zurück: {who, select, person {{person} hat den übergeordneten "
            "Eintrag gelöscht} former {Ein ehemaliger Benutzer hat den übergeordneten Eintrag gelöscht} other {Den "
            "übergeordneten Eintrag gibt es nicht mehr}}."
        ),
        "products.gantt_changes_gone": "Dieser Plan wurde inzwischen stark geändert. Bitte laden Sie ihn neu.",
        # Saved views (M12 spec §5.1)
        "products.not_a_gantt_view": "Diese Ansicht gibt es nicht mehr, oder sie gehört Ihnen nicht.",
        "products.gantt_view_name_taken": "Es gibt schon eine Ansicht namens „{name}“. Wählen Sie einen anderen Namen.",
        "products.gantt_view_stays_shared": (
            "Andere verwenden diese Ansicht vielleicht schon, deshalb bleibt sie eine gemeinsame. Speichern Sie "
            "stattdessen eine eigene unter einem anderen Namen."
        ),
        "products.gantt_too_many_views": (
            "In einem Plan kann es höchstens {max, number} gemeinsame Ansichten geben und ebenso viele eigene. Löschen "
            "Sie erst eine."
        ),
        # Plan templates (M12 spec §4.5)
        "products.gantt.template.blank": "Leerer Plan",
        "products.gantt.template.client_project": "Kundenprojekt",
        "products.gantt.template.construction": "Bauprojekt",
        "products.gantt.template.event": "Veranstaltung",
        "products.gantt.template.product_launch": "Produkteinführung",
        "products.not_a_gantt_template": "Diese Vorlage gibt es nicht mehr. Wählen Sie eine andere.",
        "products.gantt_template_broken": (
            "Diese Vorlage kann nicht verwendet werden: {reason, select, format {sie stammt aus einer neueren Version} "
            "twice {„{where}“ kommt zweimal vor} unknown {„{where}“ gibt es nicht} other {„{where}“ ist nicht so, wie "
            "es sein muss}}. Speichern Sie sie noch einmal aus ihrem Plan, oder wählen Sie eine andere."
        ),
        "products.gantt_template_unit": (
            "{unit, select, time {Diese Vorlage rechnet mit Uhrzeiten, der Plan mit Tagen.} other {Diese Vorlage "
            "rechnet mit Tagen, der Plan mit Uhrzeiten.}} Wählen Sie für beide dasselbe."
        ),
        "products.gantt_template_name_taken": (
            "Es gibt schon eine Vorlage namens „{name}“. Wählen Sie einen anderen Namen."
        ),
        "products.gantt_too_many_templates": "Es kann höchstens {max, number} Vorlagen geben. Löschen Sie erst eine.",
    },
}
