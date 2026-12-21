# sdlc-generated container for a WAR on Tomcat 11 (Servlet 6.1). Delete this line to take ownership of the file.
FROM tomcat:11.0-jre21-temurin
RUN rm -rf /usr/local/tomcat/webapps/* \
 && groupadd --system app && useradd --system --gid app --no-create-home app \
 && chown -R app:app /usr/local/tomcat
COPY --chown=app:app deploy/app.war /usr/local/tomcat/webapps/ROOT.war
USER app
EXPOSE 8080
CMD ["catalina.sh", "run"]
