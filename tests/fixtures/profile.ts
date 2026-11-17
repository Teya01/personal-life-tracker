import {makeDefaultProfile,type Profile} from '../../src/domain/profile';
export function makeProfile(overrides:Partial<Profile>={}):Profile{return {...makeDefaultProfile(),...overrides};}
