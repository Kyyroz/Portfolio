---
title: Student Management System
summary: "A MERN stack web application for managing students, courses, subjects, and academic operations within an educational institution."
order: 2
bodyType: ringed-planet
repo: https://github.com/Kyyroz/StudentManagementSystem
stack:
  - React 19
  - Vite
  - TailwindCSS
  - Node.js
  - Express
  - MongoDB
  - JWT
problem: "An educational institution has to keep track of users, courses, subjects, attendance, marks, assignments, and notices across different roles and permissions."
built: "A React 19 + Vite + TailwindCSS single-page app with an Express REST API and Mongoose models. Authentication uses JWT and bcryptjs password hashing, with server-side role-based access control for Admin, Teacher, and Student. Features include user management with search/filter and bulk import, course and subject management with teacher assignment, study materials, assignments and grading, attendance, marks, targeted notices, an anonymous feedback system with submission hashing, a dashboard, and a Postman collection for the API."
learned: "Areas covered: role-based authorization middleware, Mongoose data modeling for academic records, protected REST routes, and a responsive React interface."
screenshots: []
links:
  - label: Software requirements specification (SMS_DOC.md)
    href: https://github.com/Kyyroz/StudentManagementSystem/blob/main/SMS_DOC.md
---

The repository also includes a software requirements specification document and a Postman collection (`Backend/SMS_API.postman_collection.json`) for exploring the API endpoints.
