import collage from '../assets/editorial/new-york-green-collage.webp';
import study from '../assets/editorial/new-york-study.webp';
import home from '../assets/editorial/new-york-home.webp';
import life from '../assets/editorial/new-york-life.webp';
import type {Section} from './Navigation';
export function editorialArt(section:Section){return section==='meals'?home:section==='balance'||section==='activity'?life:['study','olympiads','learning'].includes(section)?study:collage;}
// Artwork is decorative; personal agenda, headings and controls stay in the DOM.
export function EditorialCover({section}:{section:Section}){return <figure className={'editorial-cover'+(section==='today'?'':' editorial-cover--compact')} aria-hidden="true"><img src={editorialArt(section)} width={2112} height={744} alt="" fetchPriority={section==='today'?'high':'auto'}/></figure>;}
