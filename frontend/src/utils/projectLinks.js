// Who may open a project page. The routes /projects/:id (and /bom, /contract, /checkins) are open to the General Manager
// and the Project Manager only (see App.jsx), so every link to one goes through here: a role that cannot open the page
// gets plain text (or a different target), never a link to a 403 page.
export const PROJECT_PAGE_ROLES = ["General Manager", "Project Manager"];

export const canOpenProjectPage = (role) => PROJECT_PAGE_ROLES.includes(role);

/** "/projects/<id><suffix>" for a role that may open it, otherwise null. suffix: "", "/checkins", "#milestones" ... */
export function projectPath(role, projectId, suffix = "") {
  if (!projectId || !canOpenProjectPage(role)) return null;
  return `/projects/${projectId}${suffix}`;
}

/** The attendance grid filtered to one project: the view every role that has the grid can open (GM, PM, HR). */
export const attendanceGridPath = (projectId) => `/attendance?project=${projectId}`;
