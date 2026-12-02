"""Stable codes for the error messages the API sends, so clients can show them in any language.

Errors keep their English ``detail`` (existing clients and logs rely on it). The exception
handlers in ``app.main`` add ``code`` and ``params`` next to it by matching the message against
this registry. Templates use ``{name}`` for the parts that vary; those parts come back in
``params``. Every message the API can send must be listed here (a test checks this).
"""

from __future__ import annotations

import re

ERROR_MESSAGES: dict[str, str] = {
    # Authentication and access
    "not_authenticated": "Not authenticated",
    "invalid_login": "Invalid login ID or password",
    "login_id_taken": "Login ID already taken",
    "login_id_invalid": "Login ID must be 3-32 letters, numbers, dots, dashes or underscores",
    "csrf_failed": "CSRF check failed",
    "invalid_origin": "Invalid origin",
    "owner_only": "Only the board owner can do this",
    "current_password_required": "Enter your current password to change your login ID",
    "current_password_wrong": "Current password is incorrect",
    # Not found
    "board_not_found": "Board not found",
    "task_not_found": "Task not found",
    "subtask_not_found": "Subtask not found",
    "status_not_found": "Status not found",
    "column_not_found": "Column not found",
    "category_not_found": "Category not found",
    "attachment_not_found": "Attachment not found",
    "file_not_found": "File not found",
    "note_not_found": "Note not found",
    "folder_not_found": "Folder not found",
    "inbox_item_not_found": "Inbox item not found",
    "folder_name_taken": "A folder with that name already exists",
    "folder_name_required": "Folder name is required",
    "inbox_title_required": "Inbox title is required",
    "notification_not_found": "Notification not found",
    "schedule_entry_not_found": "Schedule entry not found",
    "member_not_found": "Member not found",
    "login_id_not_found": "No account with that login ID",
    "plan_not_found": "Plan not found",
    "plan_day_not_found": "Day not found",
    "plan_item_not_found": "Item not found",
    "doc_not_found": "Document not found",
    "doc_page_not_found": "Page not found",
    "doc_comment_not_found": "Comment not found",
    "doc_revision_not_found": "Page version not found",
    "not_found": "{label} not found",
    # Boards and sharing
    "board_name_taken": "A board with that name already exists",
    "board_name_exists": "A board named \"{name}\" already exists",
    "board_name_required": "Board name is required",
    "last_active_board": "The last active board cannot be archived",
    "archived_boards_not_reorderable": "Archived boards cannot be reordered",
    "active_board_not_deletable": "Active boards cannot be deleted. Archive the board first.",
    "board_files_not_deleted": "Could not delete board files",
    "already_own_board": "You already own this board",
    "already_member": "{name} is already on this board",
    "assignee_not_on_board": "Tasks can only be assigned to people on this board",
    # Statuses and categories
    "status_has_tasks": "This status still has tasks. Move them to another status before archiving.",
    "status_with_tasks_not_deletable": "Statuses with tasks cannot be deleted",
    "last_active_status": "The last active status cannot be archived",
    "archived_statuses_not_reorderable": "Archived statuses cannot be reordered",
    "choose_active_status": "Choose a valid active status to move tasks into",
    "status_name_required": "Status name is required",
    "status_names_unique": "Status names must be unique",
    "status_count_range": "Provide between 1 and 20 statuses",
    "completed_status_required": "At least one status must count as completed",
    "category_required": "Category is required",
    "category_name_required": "Category name is required",
    "category_name_exists": "A category named \"{name}\" already exists on this board",
    "invalid_color": "Color must be one of: {options}",
    "invalid_icon": "Icon must be one of: {options}",
    "category_other_board": "Category does not belong to the same board as the task",
    "uncategorized_missing": "Uncategorized category is missing for this board",
    "category_id_null": "category_id cannot be null",
    # Tasks and moving
    "task_version_stale": "Task version is stale; refresh and try again",
    "anchor_not_in_list": "Anchor item is not in the target list",
    "start_after_due": "start_date must be on or before due_date",
    "title_required": "Title is required",
    "name_required": "Name is required",
    "text_required": "Text is required",
    "field_required": "{field} is required",
    "priority_required": "Priority is required",
    "move_into_archived_status": "Cannot move a task into an archived status",
    "place_in_archived_status": "Cannot place a task in an archived status",
    "move_to_other_board_status": "Cannot move a task to a status on another board",
    "move_same_status": "Tasks cannot be moved into the same status",
    "move_to_archived_board": "Tasks cannot be moved to an archived board",
    "task_already_on_board": "The task is already on this board",
    "target_board_no_statuses": "The target board has no statuses yet",
    "choose_target_status": "Choose an active status on the target board",
    "no_completed_status": "This board has no completed status to move the task to",
    "subtask_no_nesting": "A sub-task cannot have its own sub-tasks",
    "subtask_title_required": "Subtask title is required",
    "move_parent_instead": "Move the parent task to move its sub-tasks",
    "remind_at_needs_timezone": "remind_at must include a timezone offset",
    "pick_future_time": "Pick a time in the future",
    "not_about_task": "This notification is not about a task",
    # Board view
    "date_range_required": "Both start_date and end_date are required",
    "end_before_start": "end_date must be on or after start_date",
    "date_range_too_long": "Date range cannot exceed {days} days",
    "invalid_date_field": "date_field must be due_date or created_at",
    # Schedule and plans
    "end_time_after_start": "end_time must be later than start_time",
    "week_start_required": "week_start is required for this-week entries",
    "week_start_monday": "week_start must be a Monday",
    "not_on_this_date": "Schedule does not occur on this date",
    "plan_day_taken": "This plan already has that day",
    # Docs
    "doc_comment_access": "You need comment access to this document",
    "doc_edit_access": "You need edit access to this document",
    "doc_manage_access": "Only people who manage this document can do this",
    "doc_archived": "Archived documents are read-only. Restore the document first.",
    "doc_protected": "This document is protected. Someone who manages it can turn this off.",
    "doc_page_protected": "This page is protected. Someone who manages the document can turn this off.",
    "doc_reload_app": "Reload the app to edit this page. It uses newer features.",
    "doc_template_not_found": "Template not found",
    "doc_not_a_page": "This can only be done with a page",
    "doc_page_already_here": "The page is already in this document",
    "doc_cover_invalid": "Choose a color or an image from this document as the cover",
    "doc_assignee_no_access": "Comments can only be assigned to people who can comment on this document",
    "doc_comment_not_assignable": "Only the first comment of a thread can be assigned",
    "doc_board_archived": "Choose a board that is not archived",
    "doc_already_created": "This document was already created with other details. Close this form to find it in the list.",
    "doc_page_version_stale": "This page was changed somewhere else",
    "doc_page_cycle": "A page cannot be moved inside itself or its subpages",
    "doc_last_page": "A document must keep at least one page",
    "doc_content_invalid": "The page content is not valid",
    "doc_content_too_large": "The page is too large",
    "doc_images_only": "Only images can be added to a document",
    "doc_image_not_uploaded": "Images must be uploaded to the document",
    "doc_share_manager": "This person already manages the document",
    "doc_mention_no_access": "You can only mention people who can open this document",
    "doc_comment_not_thread": "Only the first comment of a thread can be resolved",
    "comment_required": "Comment is required",
    # Files and links
    "empty_file": "Empty file",
    "file_too_large": "File exceeds {bytes} bytes",
    "extension_not_allowed": "File extension '{extension}' is not allowed",
    "content_type_not_allowed": "Content type '{type}' is not allowed",
    "invalid_storage_key": "Invalid storage key",
    "url_required": "URL is required",
    "invalid_url": "Invalid URL",
    "unsafe_url": "Unsafe URL",
    "http_urls_only": "Only http and https URLs are allowed",
    # Settings
    "invalid_timezone": "Invalid timezone",
    "timezone_not_valid": "Timezone is not valid",
    "setting_not_null": "{key} cannot be null",
    # Fallbacks
    "validation_failed": "Some of the values are not valid",
    "internal_error": "Internal server error",
}


def _compile(template: str) -> re.Pattern[str]:
    pattern = ""
    for literal, name in re.findall(r"([^{]*)(?:\{(\w+)\})?", template):
        pattern += re.escape(literal)
        if name:
            pattern += f"(?P<{name}>.+?)"
    return re.compile(f"^{pattern}$")


# Exact messages first so a template like "{key} cannot be null" never shadows a fixed message.
_EXACT = {message: code for code, message in ERROR_MESSAGES.items() if "{" not in message}
_TEMPLATES = [
    (code, _compile(message)) for code, message in ERROR_MESSAGES.items() if "{" in message
]


def error_code(message: str) -> tuple[str, dict[str, str]] | None:
    """The code and parameters for an API error message, or None if it is not registered."""
    message = message.strip()
    if message in _EXACT:
        return _EXACT[message], {}
    for code, pattern in _TEMPLATES:
        found = pattern.match(message)
        if found:
            return code, found.groupdict()
    return None
