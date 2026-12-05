import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { projectPath } from "../../utils/projectLinks";

/** A project's name: a link to its page for the roles that may open it, plain text for everyone else (HR gets no 403 page). */
export function ProjectName({ projectId, name, suffix = "", className }) {
  const { user } = useAuth();
  const to = projectPath(user?.role, projectId, suffix);
  return to ? <Link to={to} className={className}>{name}</Link> : <span className={className}>{name}</span>;
}
