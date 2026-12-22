# Database

PostgreSQL 16, defined in `database/schema.prisma`. The SQL that creates it is in `database/migrations/`.

## The academic core

```
HomeSection 1─∞ SectionMembership ∞─1 Student 1─∞ Enrolment ∞─1 SubjectGroup ∞─1 Subject
                                         │                          │
                                         │                          ├─∞ GroupTeacher ∞─1 Teacher
                                         │                          ├─∞ TimetableEntry, ScheduleOverride
                                         ├─∞ AttendanceRecord ∞─1 AttendanceSession (belongs to the group)
                                         └─∞ Mark ∞─1 Assessment (belongs to the subject and term)
```

| Area | Tables |
|---|---|
| People and access | User, UserRole, RolePermission, Session, Device, PasswordResetRequest |
| Structure | Institution, Department, Programme, AcademicYear, Term, HomeSection, SectionMembership, Student, Teacher, Coordinator, CoordinatorSection |
| Subjects and groups | Subject, SubjectGroup, GroupTeacher, Enrolment, EnrolmentHistory, EnrolmentRequest |
| Timetable | TimetableSource, TimetableVersion, TimetableEntry, TimetableLink, Room, ClassChangeRequest, ScheduleOverride |
| Attendance | AttendanceSession, AttendanceQrToken, AttendanceChallenge, AttendanceRecord, AttendanceAudit, CorrectionRequest, SuspiciousFlag |
| Marks | Assessment, Mark, MarkHistory, GradeScale, TermResult |
| Services | Assignment, Submission, Exam, LeaveRequest, SupportTicket, TicketComment, Document, FeedbackForm, FeedbackParticipation, FeedbackResponse, StoredFile |
| Messages | Announcement, AnnouncementTarget, Notification, NotificationDelivery |
| Mentorship | MentorProfile, MentorshipRequest, MentorshipMessage, MentorshipResource, MentorshipReport |
| System | AuditLog, Integration, ImportJob, JobRun, SystemSetting |

## Rules the database itself enforces

- One active home section per student, and one login per person.
- One live enrolment per student, subject, term and class type. A lecture group and a lab group of the same subject can both be active.
- One attendance record per student and session, and one open session per group.
- One mark per student and assessment. A mark is either a score or a status such as absent, never both.
- One current term, and one active timetable per source.
- Maximum marks above minimum, weights not negative, capacity above zero.
- Students, groups, sessions and marks that others refer to can't be deleted.

## What is never stored

Passwords, session tokens, reset links and QR codes are stored only as hashes. Google and Microsoft tokens are encrypted with `APP_SECRET`. Anonymous feedback answers are stored without a name or time.

## Changing it

Edit `schema.prisma`, then add a new folder under `database/migrations/` with the SQL. Never edit a migration that has already run: `npm run db:migrate` refuses to continue if one was changed. Each migration runs completely or not at all.
